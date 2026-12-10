package greet

import "strings"

var hello = map[string]string{
	"da": "Hej",
	"de": "Hallo",
	"en": "Hello",
	"es": "Hola",
	"fr": "Bonjour",
	"it": "Ciao",
	"ja": "Konnichiwa",
	"nl": "Hallo",
	"pt": "Olá",
	"pl": "Cześć",
	"sv": "Hej",
	"tr": "Merhaba",
}

// Hello returns the word for hello in lang, in English when it is unknown.
func Hello(lang string) string {
	if word, ok := hello[strings.ToLower(lang)]; ok {
		return word
	}
	return hello["en"]
}
