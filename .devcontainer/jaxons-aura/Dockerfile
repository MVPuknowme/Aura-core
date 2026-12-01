FROM mcr.microsoft.com/devcontainers/base:bookworm

# Docker seeds an empty volume from this directory at first mount.
RUN install -d -m 0700 -o vscode -g vscode /home/vscode/.jaxons-aura
COPY check-runtime.cjs /usr/local/lib/jaxons-aura/check-runtime.cjs
