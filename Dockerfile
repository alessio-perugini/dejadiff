# Go cross-compiles on the machine that builds the image, so this stage needs
# no emulation for the arm64 image.
FROM --platform=$BUILDPLATFORM golang:1.27.3-alpine AS build
WORKDIR /src
COPY go.mod ./
COPY cmd/ cmd/
COPY pkg/ pkg/
COPY web/web.go web/
COPY web/dist/ web/dist/
ARG TARGETOS TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /out/dejadiff ./cmd/dejadiff

FROM alpine:3.24
# git 2.52 or newer; difftastic and delta are the external diff engines; tini
# reaps the processes git leaves behind, like its detached maintenance, which
# dejadiff as PID 1 would keep as zombies.
RUN apk add --no-cache git difftastic delta tini \
 && adduser -D -u 10001 dejadiff \
 && install -d -o dejadiff -g dejadiff /data
COPY --from=build /out/dejadiff /usr/local/bin/dejadiff
USER dejadiff
EXPOSE 7777
# The flags are in the entrypoint, so that the ones given to docker run come
# after them, and win.
ENTRYPOINT ["/sbin/tini", "--", "dejadiff", "-addr", ":7777", "-data", "/data"]
