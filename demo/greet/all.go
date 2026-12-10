package greet

import "strings"

// GreetAll returns one greeting for all the names, the last two joined with "and".
func GreetAll(names ...string) string {
	if n := len(names); n > 1 {
		names = append(names[:n-2:n-2], names[n-2]+" and "+names[n-1])
	}
	return Greet(strings.Join(names, ", "))
}
