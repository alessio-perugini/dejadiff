// Package greet is a throwaway package for a dejadiff demo pull request.
package greet

import "fmt"

// Greet returns a greeting for name.
func Greet(name string) string {
	if name == "" || name == "-" {
		name = "there"
	}
	return fmt.Sprintf("%s, %s!", Hello("en"), name)
}
