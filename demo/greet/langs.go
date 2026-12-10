package greet

var hello = map[string]string{
	"en": "Hello",
	"it": "Ciao",
	"de": "Hallo",
}

// Hello returns the word for hello in lang, in English when it is unknown.
func Hello(lang string) string {
	if word, ok := hello[lang]; ok {
		return word
	}
	return hello["en"]
}
