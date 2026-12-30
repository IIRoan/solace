# Solace

Open source calendar and email, together on the web and in two separate mobile apps.

[Open Solace](https://solace.onl) · [Contribute](CONTRIBUTING.md) · [Report a security issue](SECURITY.md)

![Solace Mail in dark mode with Maya’s Saturday plans open beside the inbox](docs/readme/inbox-dark.png)

![Solace Calendar in dark mode showing the Saturday market at ten and lunch at Komet at noon](docs/readme/week-dark.png)

Solace encrypts personal event details on your device. The server sees event times, and the mail server can read ordinary email during delivery. [More on privacy](https://solace.onl/privacy)

## How it runs

```mermaid
flowchart LR
  you["Browsers and apps"] -- HTTPS --> bunny["bunny.net"]
  mail["Other mail servers"] -- SMTP --> servers
  bunny -- "still encrypted" --> servers
  subgraph servers ["Two servers in Amsterdam"]
    a["solace01"] <-- "copy of the databases" --> b["solace02"]
  end
  servers -- "encrypted backups" --> storj["Storj"]
```

Solace runs on two servers at Servury with encrypted disks and encrypted memory. Both run the same software and hold a copy of the databases, so one can take over from the other. bunny.net passes connections on to a server that works, without decrypting them, and hosts the [status page](https://status.solace.onl). Mail from other servers comes straight to ours.

| Part | Source | Guide |
| --- | --- | --- |
| Website | [apps/web](apps/web) | [CONTRIBUTING.md](CONTRIBUTING.md) |
| API | [apps/backend](apps/backend) | [AGENTS.md](AGENTS.md) |
| Reminders and push | [apps/notifications](apps/notifications) | [README](apps/notifications/README.md) |
| Mail server | [apps/stalwart](apps/stalwart) | [README](apps/stalwart/README.md) |
| iPhone apps | [apps/native-calendar](apps/native-calendar), [apps/native-mail](apps/native-mail) | [Calendar](apps/native-calendar/README.md), [Mail](apps/native-mail/README.md) |
| Hosting | [.zeabur](.zeabur) | [README](.zeabur/README.md) |

## License

Solace is free software, licensed under the [GNU Affero General Public License v3.0 only](LICENSE). If you run a modified version as a network service, AGPL section 13 requires you to offer its source code to its users.

The mail server uses Stalwart under AGPL-3.0-only. Its [build recipe](apps/stalwart/Dockerfile.binary) packages the source alongside the binary and applies Solace’s patches for [subject search](apps/stalwart/stalwart-subject-search.patch) and [DMARC verification](apps/stalwart/stalwart-local-dmarc.patch).

See [Solace’s licenses and credits](https://solace.onl/licenses) for client packages, native libraries, artwork and server dependencies. The Inter font is under the [SIL Open Font License](packages/ui/src/font/inter-font/LICENSE.txt).
