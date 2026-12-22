# Solace

Open source calendar and email, together on the web and in two separate mobile apps.

[Open Solace](https://solace.onl) · [Contribute](CONTRIBUTING.md) · [Report a security issue](SECURITY.md)

![Solace Mail in dark mode with Maya’s Saturday plans open beside the inbox](docs/readme/inbox-dark.png)

![Solace Calendar in dark mode showing the Saturday market at ten and lunch at Komet at noon](docs/readme/week-dark.png)

Solace encrypts personal event details on your device. The server sees event times, and the mail server can read ordinary email during delivery. [More on privacy](https://solace.onl/privacy)

## License

Solace is free software, licensed under the [GNU Affero General Public License v3.0 only](LICENSE). If you run a modified version as a network service, AGPL section 13 requires you to offer its source code to its users.

The mail server uses Stalwart under AGPL-3.0-only. Its [build recipe](apps/stalwart/Dockerfile.binary) packages the source alongside the binary and applies Solace’s patches for [subject search](apps/stalwart/stalwart-subject-search.patch) and [DMARC verification](apps/stalwart/stalwart-local-dmarc.patch).

Third-party packages keep their own licenses. `bun run notices` checks that each is AGPL-compatible and regenerates the notices shown on [solace.onl/licenses](https://solace.onl/licenses) and in each app's Open source licenses page. The Inter font is under the [SIL Open Font License](packages/ui/src/font/inter-font/LICENSE.txt).
