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

# Open Code Review, the ocr command that does the AI reviews: a static binary
# for each architecture, checked against the checksums of its release. A new
# version changes the address and both checksums, from its sha256sum.txt.
FROM scratch AS ocr-amd64
ADD --chmod=755 --checksum=sha256:298a7fde6d3f9b9fe16f0fd29e280f2cfb1e1386a9fae2956a7ae3020dce4e2a \
  https://github.com/alibaba/open-code-review/releases/download/v1.15.2/opencodereview-linux-amd64 /ocr
FROM scratch AS ocr-arm64
ADD --chmod=755 --checksum=sha256:0c66d7f38e79ebeaae7151e350343effd5bef56dcad463bfad675f286a66d379 \
  https://github.com/alibaba/open-code-review/releases/download/v1.15.2/opencodereview-linux-arm64 /ocr
FROM ocr-${TARGETARCH} AS ocr
ADD --chmod=644 --checksum=sha256:1945665fdb6968a66ea29438ddee0aee23035365c862e5c4a75b62b303340acf \
  https://raw.githubusercontent.com/alibaba/open-code-review/v1.15.2/LICENSE /LICENSE

FROM alpine:3.24
# git 2.52 or newer; difftastic and delta are the external diff engines; tini
# reaps the processes git leaves behind, like its detached maintenance, which
# dejadiff as PID 1 would keep as zombies.
RUN apk add --no-cache git difftastic delta tini \
 && adduser -D -u 10001 dejadiff \
 && install -d -o dejadiff -g dejadiff /data
COPY --from=ocr /ocr /usr/local/bin/ocr
COPY --from=ocr /LICENSE /usr/share/licenses/open-code-review/LICENSE
COPY --from=build /out/dejadiff /usr/local/bin/dejadiff
# ocr keeps its settings, with the key of the model provider, and its logs in
# the data volume: the image has none.
ENV OCR_HOME=/data/ocr DEJADIFF_CONTAINER=1
USER dejadiff
EXPOSE 7777
# The flags are in the entrypoint, so that the ones given to docker run come
# after them, and win.
ENTRYPOINT ["/sbin/tini", "--", "dejadiff", "-addr", ":7777", "-data", "/data"]
