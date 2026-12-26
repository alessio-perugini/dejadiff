package ocr

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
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

// Provider is a model provider set in ocr. Its key stays in ocr's settings:
// dejadiff reads around it.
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
	// Default is set on the provider ocr uses when none is asked for.
	Default bool `json:"default,omitempty"`
}

// entry is a provider as ocr's settings have it, without its key.
type entry struct {
	URL      string   `json:"url"`
	Protocol string   `json:"protocol"`
	Model    string   `json:"model"`
	Models   []string `json:"models"`
}

// preset is a provider ocr knows, as ocr llm providers lists it.
type preset struct {
	Name   string   `json:"name"`
	Title  string   `json:"displayName"`
	URL    string   `json:"baseUrl"`
	Models []string `json:"models"`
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

// Providers lists the providers set in ocr, its default first: none when
// ocr takes its model from the environment. It asks no provider anything, so
// the models are the ones ocr's settings and its own list name: a provider of
// the user's own may well have others.
func Providers(ctx context.Context) ([]Provider, error) {
	var config struct {
		Provider  string           `json:"provider"`
		Model     string           `json:"model"`
		Providers map[string]entry `json:"providers"`
		Custom    map[string]entry `json:"custom_providers"`
	}
	data, err := os.ReadFile(filepath.Join(home(), "config.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return []Provider{}, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, &config); err != nil {
		return nil, fmt.Errorf("read ocr's settings: %w", err)
	}
	known := map[string]preset{}
	if len(config.Providers) > 0 {
		out, err := exec.CommandContext(ctx, command, "llm", "providers", "--json").Output()
		if err != nil {
			return nil, fmt.Errorf("ocr llm providers: %w", err)
		}
		var presets []preset
		if err := json.Unmarshal(out, &presets); err != nil {
			return nil, fmt.Errorf("ocr llm providers: %w", err)
		}
		for _, p := range presets {
			known[p.Name] = p
		}
	}

	list := []Provider{}
	add := func(name string, e entry, custom bool) {
		k := known[name]
		p := Provider{Name: name, Title: k.Title, Default: name == config.Provider, Model: e.Model}
		if p.Model == "" && p.Default {
			p.Model = config.Model
		}
		if u, err := url.Parse(cmp.Or(e.URL, k.URL)); err == nil {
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
		list = append(list, p)
	}
	for name, e := range config.Providers {
		add(name, e, false)
	}
	for name, e := range config.Custom {
		add(name, e, true)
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
