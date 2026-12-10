package greet

import (
	"fmt"
	"strings"
)

// Farewell returns a goodbye for name.
func Farewell(name string) string {
	return fmt.Sprintf("Goodbye, %s!", strings.TrimSpace(name))
}
