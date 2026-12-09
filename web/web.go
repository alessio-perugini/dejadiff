// Package web holds the page, which Vite builds from web/src into web/dist
// (npm run build). The build is committed, so go build needs no node.
package web

import "embed"

//go:embed dist
var Dist embed.FS
