package greet

import "strings"

// GreetAll returns one greeting for all the names.
func GreetAll(names ...string) string {
	return Greet(strings.Join(names, ", "))
}
