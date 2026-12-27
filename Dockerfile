# The server, with the web client it hands out.

FROM oven/bun:1.4 AS web
WORKDIR /web
COPY web/package.json web/bun.lock ./
RUN bun install --frozen-lockfile
COPY web ./
RUN bun run build

FROM debian:trixie-slim AS server
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates clang curl git lld \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /pad
COPY package.blood package.lock ./
RUN version="$(sed -n 's/.*toolchain: "\(.*\)".*/\1/p' package.blood)" \
    && curl -fsSL "https://raw.githubusercontent.com/anomalyco/blood/v$version/tools/install/install.sh" -o /tmp/install.sh \
    && sh /tmp/install.sh --version "$version"
ENV PATH="/root/.blood/bin:$PATH"
RUN blood pkg fetch
COPY src ./src
# Small home servers often have a processor without AVX2, which Blood uses unless told not to.
RUN mkdir bin && BLOOD_CPU=generic blood build pad.main -o bin/pad-server

FROM debian:trixie-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 1000 --create-home pad \
    && install -d -o pad -g pad -m 700 /data
COPY --from=server /pad/bin/pad-server /usr/local/bin/pad-server
COPY --from=web /web/dist /usr/local/share/pad/web
USER pad
WORKDIR /data
VOLUME /data
EXPOSE 4747
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
    CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/4747 && printf 'GET / HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n' >&3 && read -r _ status _ <&3 && [ \"$status\" = 200 ]"]
# It has to listen on every interface of the container. Which of the host's it is on is up to `ports`.
ENTRYPOINT ["pad-server", "--all-interfaces", "--data", "/data", "--web", "/usr/local/share/pad/web"]
