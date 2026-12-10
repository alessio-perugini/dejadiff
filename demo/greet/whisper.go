package greet

import "strings"

// Whisper returns a quiet greeting for name, without the exclamation mark.
func Whisper(name string) string {
	return strings.ToLower(strings.TrimSuffix(Greet(name), "!"))
}
