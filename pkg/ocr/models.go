package ocr

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// Choice is the model a review asks for, instead of the one ocr is set to:
// a provider set in ocr, a model of it, or both. Each is empty for ocr's own.
type Choice struct {
	Provider string `json:"provider,omitempty"`
	Model    string `json:"model,omitempty"`
}

// maxName bounds the name of a provider or a model.
const maxName = 200

// Valid tells whether the names of c can be ones: ocr tells the rest.
func (c Choice) Valid() bool {
	for _, s := range []string{c.Provider, c.Model} {
		if len(s) > maxName || s != strings.TrimSpace(s) || strings.ContainsFunc(s, func(r rune) bool { return r < ' ' || r == 0x7f }) {
			return false
		}
	}
	return true
}

// args are the flags that ask ocr for c, for one run: its settings stay.
func (c Choice) args() []string {
	var args []string
	if c.Provider != "" {
		args = append(args, "--provider="+c.Provider)
	}
	if c.Model != "" {
		args = append(args, "--model="+c.Model)
	}
	return args
}

// Provider is a model provider set in ocr, without its key.
type Provider struct {
	Name  string `json:"name"`
	Title string `json:"title,omitempty"` // of a provider ocr knows
	Host  string `json:"host,omitempty"`  // where the code goes
	// Model is the one it is set to, and Models the ones ocr lists for it,
	// that one first.
	Model  string   `json:"model,omitempty"`
	Models []string `json:"models"`
	// Only is set when ocr takes no other model than Models.
	Only bool `json:"only,omitempty"`
	// Asks is set when Models can ask it which models it has.
	Asks bool `json:"asks,omitempty"`
	// Default is set on the provider ocr uses when none is asked for.
	Default bool `json:"default,omitempty"`
}

// entry is a provider as ocr's settings have it.
type entry struct {
	URL      string   `json:"url"`
	Protocol string   `json:"protocol"`
	Model    string   `json:"model"`
	Models   []string `json:"models"`
	// Key and Headers go to the provider itself, and nowhere else.
	Key        string            `json:"api_key"`
	AuthHeader string            `json:"auth_header"`
	Headers    map[string]string `json:"extra_headers"`
}

// preset is a provider ocr knows, as ocr llm providers lists it.
type preset struct {
	Name     string   `json:"name"`
	Title    string   `json:"displayName"`
	Protocol string   `json:"protocol"`
	URL      string   `json:"baseUrl"`
	Models   []string `json:"models"`
}

// home is the directory ocr keeps its settings and its logs in.
func home() string {
	if dir := os.Getenv("OCR_HOME"); dir != "" {
		return dir
	}
	dir, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, ".opencodereview")
}

// settings are the model providers of ocr's settings, and the ones it knows.
type settings struct {
	Provider  string           `json:"provider"`
	Model     string           `json:"model"`
	Providers map[string]entry `json:"providers"`
	Custom    map[string]entry `json:"custom_providers"`
	known     map[string]preset
}

// DefaultProvider is the provider ocr uses when none is asked for, empty when
// its settings name none.
func DefaultProvider() (string, error) {
	s, err := readConfig()
	return s.Provider, err
}

// readConfig reads the settings alone, without what ocr knows of them.
func readConfig() (settings, error) {
	s := settings{known: map[string]preset{}}
	data, err := os.ReadFile(filepath.Join(home(), "config.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	if err := json.Unmarshal(data, &s); err != nil {
		return s, fmt.Errorf("read ocr's settings: %w", err)
	}
	return s, nil
}

func readSettings(ctx context.Context) (settings, error) {
	s, err := readConfig()
	if err != nil || len(s.Providers) == 0 {
		return s, err
	}
	out, err := exec.CommandContext(ctx, command, "llm", "providers", "--json").Output()
	if err != nil {
		return s, fmt.Errorf("ocr llm providers: %w", err)
	}
	var presets []preset
	if err := json.Unmarshal(out, &presets); err != nil {
		return s, fmt.Errorf("ocr llm providers: %w", err)
	}
	for _, p := range presets {
		s.known[p.Name] = p
	}
	return s, nil
}

// entry is the provider name with what ocr knows of it filled in.
func (s settings) entry(name string) (e entry, ok bool) {
	if e, ok = s.Custom[name]; ok {
		return e, true
	}
	e, ok = s.Providers[name]
	e.URL, e.Protocol = cmp.Or(e.URL, s.known[name].URL), cmp.Or(e.Protocol, s.known[name].Protocol)
	return e, ok
}

// Providers lists the providers set in ocr, its default first: none when
// ocr takes its model from the environment. It asks no provider anything:
// the models are the ones ocr's settings and its own list name, and Models
// asks for the rest.
func Providers(ctx context.Context) ([]Provider, error) {
	config, err := readSettings(ctx)
	if err != nil {
		return nil, err
	}
	list := []Provider{}
	add := func(name string, custom bool) {
		e, _ := config.entry(name)
		k := config.known[name]
		p := Provider{Name: name, Title: k.Title, Default: name == config.Provider, Model: e.Model}
		if p.Model == "" && p.Default {
			p.Model = config.Model
		}
		if u, err := url.Parse(e.URL); err == nil {
			p.Host = u.Host
		}
		p.Models = []string{}
		for _, m := range slices.Concat([]string{p.Model}, e.Models, k.Models) {
			if m != "" && !slices.Contains(p.Models, m) {
				p.Models = append(p.Models, m)
			}
		}
		// ocr holds a provider of the user's own to its list, when it has one,
		// but for Bedrock, whose models go by the account.
		p.Only = custom && len(e.Models) > 0 && e.Protocol != "anthropic-bedrock"
		p.Asks = !p.Only && name != "chatgpt" && modelsURL(e) != ""
		list = append(list, p)
	}
	for name := range config.Providers {
		add(name, false)
	}
	for name := range config.Custom {
		add(name, true)
	}
	slices.SortFunc(list, func(a, b Provider) int {
		if a.Default != b.Default {
			if a.Default {
				return -1
			}
			return 1
		}
		return strings.Compare(a.Name, b.Name)
	})
	return list, nil
}

// anthropicVersion is the version of Anthropic's API asked for.
const anthropicVersion = "2023-06-01"

// modelsURL is where a provider lists its models: beside the endpoint of its
// protocol, as OpenAI's API and Anthropic's have it, which the servers that
// speak them follow. It is empty for a protocol with none, as Bedrock's.
func modelsURL(e entry) string {
	u, err := url.Parse(e.URL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return ""
	}
	path := strings.TrimRight(u.Path, "/")
	switch strings.ToLower(e.Protocol) {
	case "openai", "openai-responses":
		path = strings.TrimSuffix(strings.TrimSuffix(path, "/chat/completions"), "/responses") + "/models"
	case "anthropic":
		path = strings.TrimSuffix(strings.TrimSuffix(path, "/messages"), "/v1") + "/v1/models"
		q := u.Query()
		q.Set("limit", "1000")
		u.RawQuery = q.Encode()
	default:
		return ""
	}
	u.Path, u.RawPath = path, ""
	return u.String()
}

var (
	errNoList = errors.New("it has no list of its models")
	errNoKey  = errors.New("it does not list its models without a key, and ocr's settings hold none to ask with")
)

// modelsClient follows no redirect: the headers of ocr's settings are for the
// address they are set with.
var modelsClient = &http.Client{
	Timeout:       8 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// Ask is how to reach a provider when what ocr's settings have for it will
// not do: another address for its list of models, or other headers, each over
// the one of the same name in the settings. The headers go with the reviews
// too: a gateway may route by them, and answer for the models of its list
// only when both are asked the same way.
type Ask struct {
	URL     string            `json:"url,omitempty"`
	Headers map[string]string `json:"headers,omitempty"`
}

// env is the variable that has ocr send a's headers in a review, for that run,
// over those of its settings and what the variable held: none without them.
func (a Ask) env() []string {
	if len(a.Headers) == 0 {
		return nil
	}
	const name = "OCR_LLM_EXTRA_HEADERS"
	var pairs []string
	if was := os.Getenv(name); was != "" {
		pairs = append(pairs, was)
	}
	for _, k := range slices.Sorted(maps.Keys(a.Headers)) {
		pairs = append(pairs, fmt.Sprintf(`%s="%s"`, k, a.Headers[k]))
	}
	return []string{name + "=" + strings.Join(pairs, ",")}
}

// over is the address to ask and the provider with a's headers. At another
// host neither the key nor the headers of ocr's settings go along: they are
// for the provider.
func (a Ask) over(e entry) (string, entry) {
	address := modelsURL(e)
	if a.URL != "" {
		to, err := url.Parse(a.URL)
		if own, ownErr := url.Parse(e.URL); err != nil || ownErr != nil || to.Scheme != own.Scheme || to.Host != own.Host {
			e.Key, e.Headers = "", nil
		}
		address = a.URL
	}
	headers := map[string]string{}
	for _, from := range []map[string]string{e.Headers, a.Headers} {
		for k, v := range from {
			headers[http.CanonicalHeaderKey(k)] = v
		}
	}
	e.Headers = headers
	return address, e
}

// Models asks the provider name which models it has, at the address and with
// the headers ocr's settings have for it, or as ask says. The key goes along only when the
// provider refuses to answer without. No code is sent.
func Models(ctx context.Context, name string, ask Ask) ([]string, error) {
	config, err := readSettings(ctx)
	if err != nil {
		return nil, err
	}
	e, ok := config.entry(name)
	if !ok {
		return nil, fmt.Errorf("ocr has no provider %q", name)
	}
	address, e := ask.over(e)
	if address == "" {
		return nil, errNoList
	}
	body, status, err := getModels(ctx, address, e, false)
	if err == nil && (status == http.StatusUnauthorized || status == http.StatusForbidden) {
		if strings.TrimSpace(e.Key) == "" {
			return nil, errNoKey
		}
		body, status, err = getModels(ctx, address, e, true)
	}
	if err != nil {
		// The error of the client names the address, which may hold a key.
		if ue := (*url.Error)(nil); errors.As(err, &ue) {
			err = ue.Err
		}
		return nil, fmt.Errorf("it does not answer: %w", err)
	}
	if status == http.StatusNotFound || status == http.StatusMethodNotAllowed {
		return nil, errNoList
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("it answered %d %s", status, http.StatusText(status))
	}
	var list struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &list); err != nil {
		return nil, errNoList
	}
	models := []string{}
	for _, m := range list.Data {
		if c := (Choice{Model: m.ID}); m.ID != "" && c.Valid() && !slices.Contains(models, m.ID) {
			models = append(models, m.ID)
		}
	}
	return models, nil
}

func getModels(ctx context.Context, address string, e entry, key bool) (body []byte, status int, err error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, 0, err
	}
	anthropic := strings.EqualFold(e.Protocol, "anthropic")
	if anthropic {
		req.Header.Set("anthropic-version", anthropicVersion)
	}
	if key {
		if anthropic && !strings.EqualFold(e.AuthHeader, "authorization") {
			req.Header.Set("x-api-key", e.Key)
		} else {
			req.Header.Set("Authorization", "Bearer "+e.Key)
		}
	}
	for k, v := range e.Headers {
		req.Header.Set(k, v)
	}
	res, err := modelsClient.Do(req) // #nosec G704 -- the address of the user's own settings.
	if err != nil {
		return nil, 0, err
	}
	defer func() { _ = res.Body.Close() }()
	body, err = io.ReadAll(io.LimitReader(res.Body, 4<<20))
	return body, res.StatusCode, err
}
