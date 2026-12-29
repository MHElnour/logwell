# Security

## Reporting a problem

Please report a security problem in private, not in a public issue: open [Report a vulnerability](https://github.com/MHElnour/logwell/security/advisories/new) and say what can happen, how to see it, and which version of Logwell and Obsidian you use. Leave out personal tasks, notes and passwords.

You get an answer there. Once a fixed version is out, the report is published with thanks to you, unless you prefer not to be named.

## Supported versions

Fixes go into the latest release. Please update before you report.

## What is checked

Every change and every release must pass a scan of the code and a check of the packages it uses for known security problems. Each released file carries a build attestation, so you can check that it was built from this repository:

```sh
gh attestation verify main.js --repo MHElnour/logwell
```
