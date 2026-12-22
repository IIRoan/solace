# Solace

Open source calendar and email, together on the web and in two separate mobile apps.

[Open Solace](https://solace.onl) · [Contribute](CONTRIBUTING.md) · [Report a security issue](SECURITY.md)

![Solace Mail in dark mode with Maya’s Saturday plans open beside the inbox](docs/readme/inbox-dark.png)

![Solace Calendar in dark mode showing the Saturday market at ten and lunch at Komet at noon](docs/readme/week-dark.png)

Solace encrypts personal event details on your device. The server sees event times, and the mail server can read ordinary email during delivery. [More on privacy](https://solace.onl/privacy)

## License

Solace is free software, licensed under the [GNU Affero General Public License v3.0 only](LICENSE). If you run a modified version as a network service, AGPL section 13 requires you to offer its source code to its users.

The mail image uses Stalwart 1.3.2 with Solace's patches for PostgreSQL subject search and DMARC verification of local submissions. The corresponding source, patches and build recipe accompany the binary in the [stalwart-v1.3.2-solace.1 release](https://github.com/IIRoan/solace/releases/tag/stalwart-v1.3.2-solace.1), distributed under AGPL-3.0-only.

Third-party packages keep their own licenses; `bun run notices` checks that each is AGPL-compatible and regenerates the notices shown at `/licenses` and in each app's Open source licenses page. The Inter font is under the SIL Open Font License (`packages/ui/src/font/inter-font/LICENSE.txt`).
