// Package greet is a throwaway package for a dejadiff demo pull request.
package greet

import (
	"fmt"
	"strings"
)

// Greet returns a greeting for name.
func Greet(name string) string {
	name = strings.TrimSpace(name)
	if name == "" || name == "-" {
		name = "there"
	}
	return fmt.Sprintf("%s %s!", Hello("en"), name)
}
