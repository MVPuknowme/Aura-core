# Running Jaxon’s Aura in isolation

From the Aura-Core checkout, start the dedicated profile with the Dev Container CLI.

```powershell
devcontainer up --workspace-folder . --config .devcontainer/jaxons-aura/devcontainer.json
devcontainer exec --workspace-folder . --config .devcontainer/jaxons-aura/devcontainer.json node /usr/local/lib/jaxons-aura/check-runtime.cjs
```

Docker builds the image and installs Node 22 and pnpm on the build host. At runtime the container has loopback networking only. Its read-only workspace contains `apps/jaxons-aura`. Edit app source on the host. The profile starts no web server and publishes no ports. The private named volume `jaxons-aura-private-evidence` remains available under `/home/vscode/.jaxons-aura`. Existing files keep their ownership and contents. A volume with an unexpected owner or mode fails the startup check and requires inspection by its owner.

When replacing a container created with the older profile, rebuild the container and retain the named volume. An already-running instance keeps the network and mounts it received at creation. Use the CLI profile without extra host mounts, forwarded credentials or editor agents to reproduce the CI checks. The dedicated workflow inspects Docker’s effective mounts and network, runs the startup checks, and verifies volume persistence across container recreation on a disposable runner.

Desktop requests matching the Jaxon’s Aura intent receive a local informational reply. The CLI profile has no connection to the SKYGRID cloud director. Live Azure assistance would require a separately configured integration.
