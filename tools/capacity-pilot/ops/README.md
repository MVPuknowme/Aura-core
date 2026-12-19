# Validate a capacity pilot

These helpers are optional. They create no cloud resources, deploy no workloads and enable no leases. Run the local checks from the extracted project folder or from `tools/capacity-pilot` in an Aura-Core checkout. Use Node.js 24 and a fresh output directory.

```sh
node ops/check-ops.mjs
node --test tests/*.test.mjs
node scripts/drill.mjs --out evidence
```

The first command checks the template and launcher. On POSIX it supplies a local `code-server` stub that validates the launch arguments and opens no sockets. On Windows it checks the shell source only. The drill uses test data. Treat its PNPK files as local evidence with no execution authority.

## Optional editor

On a local POSIX computer with a trusted installation of code-server and `mktemp`, use an unprivileged account. Run `sh ops/open-local-editor.sh`. Open [the local editor](http://127.0.0.1:8080) on the same computer. Use a private local viewer to read the generated password from the configuration file at the printed path. Keep that file and its contents private.

The helper runs in the foreground with a temporary home, settings folder and extension folder. It disables the built-in port proxy and rejects extra arguments. It leaves the existing editor configuration untouched. The editor still has access to whatever the local account can access. Use only trusted project files, avoid machines that automatically publish ports, and never forward port 8080. Press **Ctrl+C** to stop. The session folder is removed on ordinary exit. Changes saved to project files persist. A hard kill can leave the private session folder behind.

## AWS validation template

`codepipeline.validation.json` is an unconfigured V2 design for reviewing a source archive with a single CodeBuild action. All AWS identifiers and the repository name are placeholders. The branch is `MVPuknowme`. The pilot must exist on the reviewed revision. A pending pull request can be tested locally from its archive.

For an independently approved AWS environment, the design assumes an existing source connection, a private artifact bucket, a dedicated pipeline role and a validation-only CodeBuild project. Use a managed Linux image supporting Node.js 24 with CodePipeline as both source and artifact provider. Do not enable privileged mode, inject production secrets or grant deployment, payment or device-management permissions.

| Source layout | CodeBuild project buildspec path |
| --- | --- |
| Pilot package at repository root | `ops/buildspec.validation.yml` |
| Full Aura-Core repository | `tools/capacity-pilot/ops/buildspec.validation.yml` |

Automatic source change detection is disabled. The template defines no deploy action. Review both the project and source revision before any AWS operation. Cloud use may incur charges. The build requires a clean checkout with no preexisting pilot `evidence` path or root `.capacity-validation-artifacts` directory. Only nonempty regular `evidence/*.pnpk` files are staged as validation output. A passing build does not prove physical capacity, outage recovery or billable usage.

### Reference material

- [AWS source connections and DetectChanges](https://docs.aws.amazon.com/codepipeline/latest/userguide/action-reference-CodestarConnectionSource.html)
- [CodeBuild runtime versions](https://docs.aws.amazon.com/codebuild/latest/userguide/runtime-versions.html)
- [CodeBuild artifact rules](https://docs.aws.amazon.com/codebuild/latest/userguide/build-spec-ref.html)
- [code-server configuration and proxy controls](https://coder.com/docs/code-server/FAQ)
