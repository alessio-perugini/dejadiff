package greet

import "strings"

// Shout returns a loud greeting for name.
func Shout(name string) string {
	return strings.ToUpper(Greet(name))
}
