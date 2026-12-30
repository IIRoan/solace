import type { Metadata } from "next";
import Link from "next/link";
import { PublicInformationPage } from "@/components/public-information-page";
import {
  PRODUCT_ROUTES,
  supportContactUrl,
} from "@workspace/calendar-core/product-info";
import {
  EVENT_ENCRYPTED_FIELDS,
  EVENT_READABLE_METADATA,
  EVENT_INVITATION_ENCRYPTION_HINT,
  MAIL_READABLE_METADATA,
} from "@workspace/calendar-core";

export const metadata: Metadata = {
  title: "Privacy",
  description:
    "How Solace Calendar and Mail handle encryption, personal data, providers, retention and account deletion.",
};

export default function PrivacyPage() {
  const contact = supportContactUrl();
  return (
    <PublicInformationPage
      eyebrow="Privacy"
      title="How Solace handles your data"
      description="Solace Calendar and Solace Mail help you manage your time and communication without advertising, profiling or data sales. This page explains the data the service handles and the limits of its encryption."
      currentPath={PRODUCT_ROUTES.privacy}
      wallpaper="overgrown"
    >
      <div className="flex flex-col gap-8 text-sm leading-6 text-muted-foreground">
        <PrivacyOverview />
        <PrivacyDataUse />

        <div id="calendar-encryption">
          <h2 className="text-base font-semibold text-foreground">
            Calendar encryption
          </h2>
          <p className="mt-2">
            Solace encrypts event titles, descriptions, locations, colors and
            categories on your device before saving them. Enabling reminders
            does not make these fields readable to the server.
          </p>
          <div className="mt-3 overflow-hidden rounded-lg border border-border/50">
            <table className="w-full text-[13px] leading-5">
              <caption className="sr-only">
                Encrypted event content and readable metadata
              </caption>
              <tbody className="divide-y divide-border/30">
                <tr className="align-top">
                  <th
                    scope="row"
                    className="px-3 py-2 text-left font-medium text-foreground"
                  >
                    End-to-end encrypted
                  </th>
                  <td className="px-3 py-2">
                    {EVENT_ENCRYPTED_FIELDS.join(", ")}
                  </td>
                </tr>
                <tr className="align-top">
                  <th
                    scope="row"
                    className="px-3 py-2 text-left font-medium text-foreground"
                  >
                    Server can read
                  </th>
                  <td className="px-3 py-2">
                    {EVENT_READABLE_METADATA.join("; ")}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-3">
            The names of your calendars and categories are encrypted the same way,
            including the calendars a new account starts with. Calendar colors
            and which calendar an event belongs to remain readable. Events saved
            by older app versions keep a readable color and category until one
            of your devices opens Solace, which encrypts them. Calendar search
            runs on your device, so your search words are not sent to Solace.
          </p>
          <p className="mt-3">
            Reminder emails show only the event&apos;s date and time, and their
            subject names neither; Solace resolves event details on your device
            when you open the message. iPhone alerts carry the event title and
            the reminder&apos;s lead time encrypted, so Apple sees neither; your
            iPhone decrypts them to show the event and when it starts.
          </p>
        </div>

        <div>
          <h2 className="text-base font-semibold text-foreground">
            Invitations and subscriptions
          </h2>
          <p className="mt-2">
            {EVENT_INVITATION_ENCRYPTION_HINT} Invitation content is handled by
            the server to send the email, even when your saved event is
            encrypted. Participant names, email addresses and RSVP status remain
            readable.
          </p>
          <p className="mt-3">
            Invitations that arrive by email are read by the server and stay
            readable until one of your devices opens Solace, which encrypts your
            copy; a declined invitation keeps no readable text.
            Subscribed and public calendars are fetched by the server, so their
            URLs and event details remain readable. Names you give subscribed
            calendars are encrypted on your device. Opening Solace starts
            encryption upgrades for older readable names.
          </p>
        </div>

        <div id="mail-encryption">
          <h2 className="text-base font-semibold text-foreground">
            Mail encryption
          </h2>
          <p className="mt-2">
            Mailbox storage encryption protects incoming message content after
            the mail server receives it. Ordinary incoming mail is readable to
            the server before encryption. Transport encryption between mail
            servers is separate from end-to-end encryption.
          </p>
          <p className="mt-3">
            {MAIL_READABLE_METADATA} Names of folders you create, and your label
            names, are encrypted on your device. Built-in folder names, read and
            flag status, which labels a message has, and message sizes are
            readable to the mail server. So are your auto-reply, the senders and
            domains you block or allow, and the addresses and mailing lists in
            your mail rules, because the server uses them on new mail while your
            devices are off. With the on-device search index switched
            on, Mail searches on your device and does not send your search words
            to the server; with it off, the words you search for are sent to the
            mail server. Remote images stay blocked until you allow them;
            loading them lets the sender&apos;s servers see your IP address and
            when you opened the message.
          </p>
          <p className="mt-3">
            Drafts and the copies of mail you send are encrypted to your own key
            on your device before they are saved. Mail you send to other
            providers has to leave readable so its recipients can open it; the
            server keeps only your encrypted copy, and attachments uploaded for
            that mail are removed within about two hours. The outgoing message
            waits in the mail queues until it is delivered, for at most about
            five days. Emails Solace sends
            for you, such as invitations and reminders, come from a no-reply
            address that keeps no copy. Older mail without an encrypted payload,
            including drafts and Sent copies, remains readable to the mail server.
          </p>
          <p className="mt-3">
            When a sender encrypts with your OpenPGP public key before sending,
            the content inside that payload is end-to-end encrypted. Attachments
            outside the payload are not covered. Detecting a PGP payload alone
            does not prove it was encrypted before delivery. Signature
            verification is a separate check.
          </p>
          <p className="mt-3">
            Mail vaults use a random secret sealed to your account encryption key.
            The server stores only encrypted vault backups. The backend can still authenticate to the mailbox, and
            invitation processing reads readable mail content when available.
          </p>
        </div>

        <div>
          <h2 className="text-base font-semibold text-foreground">
            Protecting your keys
          </h2>
          <p className="mt-2">
            Your sign-in password also protects your encryption keys; it is not
            the mail vault secret. Signing in on a device opens your keys there,
            and changing your password rewraps your existing keys to the new one
            in the same step rather than re-encrypting your content. Up-to-date
            Solace apps never send your password: they send a key derived from
            it on your device, and Solace stores only a salted hash of that key.
            Connections to Solace use TLS.
          </p>
          <p className="mt-3">
            Keep your password safe. If you forget it, your recovery kit resets
            it: the kit&apos;s key opens your existing keys on your device, so
            your content stays readable, and Solace stores only a hash of a key
            derived from it. Without your password or your recovery kit, no
            one, including Solace, can open your encrypted content.
          </p>
        </div>

        <div>
          <h2 className="text-base font-semibold text-foreground">
            Other data
          </h2>
          <p className="mt-2">
            Contacts, app preferences such as theme and working hours, and mail
            settings other than the ones the mail server uses (above) are
            encrypted on your device before syncing. Your time zone,
            time format, notification switches and default calendar stay
            readable so reminders and invitations work. Account details needed
            for sign-in and delivery, and uploaded profile pictures, are not
            end-to-end encrypted.
          </p>
          <p className="mt-3">
            Solace does not use your data for advertising, resale or profiling.
            There are no analytics, session replay, advertising or
            error-reporting tools, and the apps send no crash reports.
          </p>
        </div>

        <PrivacySubprocessors />
        <section id="retention" aria-labelledby="privacy-retention">
          <h2
            id="privacy-retention"
            className="text-base font-semibold text-foreground"
          >
            Retention and deletion
          </h2>
          <p className="mt-2">
            Account information, calendars, contacts, settings and mailbox data
            are kept while you use the service, until you remove the relevant
            data or delete your account. Replacing or removing a profile picture
            deletes the previous stored picture.
          </p>
          <ul className="mt-3 list-disc space-y-2 pl-5">
            <li>
              App sessions last 14 days and renew during use. Expired sessions and verification values are eligible for cleanup one
              day after expiry.
            </li>
            <li>
              Sent notification jobs are kept for seven days. Notification
              delivery logs and failed or abandoned jobs are eligible for
              cleanup after 30 days.
            </li>
            <li>
              Expired, revoked and abandoned invitation claims are eligible for
              cleanup after 30 days. Accepted invitations remain part of
              invitation history until removed with the account.
            </li>
            <li>
              Push device registrations are eligible for cleanup after 180 days
              without activity. Active apps renew their registration.
            </li>
            <li>
              A masked address is deleted when you delete it. Its random name
              stays on a list of used names, without saying whose it was, so
              nobody else is ever given it.
            </li>
            <li>
              Mail is deleted after 30 days in Trash or Spam. The mail server
              keeps delivery traces, which include IP and email addresses, for
              30 days and records of sent messages for 8 days.
            </li>
          </ul>
          <p className="mt-3">
            Cleanup runs hourly in bounded batches, and nightly on the mail
            server, so these windows describe when records become eligible for
            removal, rather than an exact deletion time.
          </p>
          <p className="mt-3">
            Solace keeps a 14-day recovery window for the app and mail
            databases. Encrypted backups and provider operational records can
            still contain data after you delete it from the live service.
          </p>
          <p className="mt-3">
            To delete your account, open the account drawer in either app,
            choose Account, then Delete account. On the web, open the command
            palette and choose Account. After you confirm with your password,
            Solace removes the mailbox, profile pictures and account-owned application records.
            Account deletion does not remove participant addresses held by other
            organizers, and recipients retain messages already delivered to them.
          </p>
        </section>
        <section id="device-data" aria-labelledby="privacy-device-data">
          <h2
            id="privacy-device-data"
            className="text-base font-semibold text-foreground"
          >
            Your device and permissions
          </h2>
          <p className="mt-2">
            The native apps keep authentication and encryption material in
            secure storage. Mail’s offline snapshot is encrypted with a key
            bound to that device. Signing out clears app sessions and saved app
            caches. Device encryption keys are removed only after Solace confirms
            that the password-protected key backup holds them. An optional on-device search index is
            encrypted; Solace does not persist its query cache as a separate
            unencrypted store. Lists ideas kept on your device stay encrypted
            and are deleted when you sign out.
          </p>
          <p className="mt-3">
            Notifications are optional and can be changed in app preferences or
            system Settings. Photo access is used only when you choose a profile
            picture; the selected image is re-encoded before upload to remove
            embedded metadata. These features do not require camera or
            microphone access.
          </p>
        </section>
        <PrivacyRights contact={contact} />
      </div>
    </PublicInformationPage>
  );
}

const DATA_USES: ReadonlyArray<readonly [string, string, string]> = [
  [
    "Account: email address, display name, password hash, passkeys, wrapped encryption keys and invitation",
    "Create your account, sign you in and protect your encrypted data",
    "Our agreement with you",
  ],
  [
    "Calendars: encrypted event content, times, recurrence, participants and subscribed feeds",
    "Show, sync and share your calendars and send the reminders you set",
    "Our agreement with you",
  ],
  [
    "Mail: messages, attachments, addresses, labels and mailbox settings, including your auto-reply, rules, and blocked and allowed senders",
    "Send, receive, store, sort and search your mail",
    "Our agreement with you",
  ],
  [
    "Contacts, other mail settings and app preferences such as theme and working hours, encrypted on your device; time zone, time format, notification switches and default calendar",
    "Keep your contacts and preferences in sync",
    "Our agreement with you",
  ],
  [
    "Profile picture, if you add one",
    "Show your picture in Solace to you and the people you correspond with",
    "Our agreement with you",
  ],
  [
    "Push notification token",
    "Deliver the reminders and new-mail alerts you turn on",
    "Your consent, which you can withdraw in Settings",
  ],
  [
    "IP address and request IDs; sign-in limits keep only a keyed hash of the IP address",
    "Limit repeated requests and keep the service secure",
    "Legitimate interest in security",
  ],
  [
    "Messages you send to support",
    "Answer your request",
    "Legitimate interest in helping you",
  ],
];

function PrivacyOverview() {
  return (
    <section id="overview" aria-labelledby="privacy-overview">
      <h2
        id="privacy-overview"
        className="text-base font-semibold text-foreground"
      >
        Overview
      </h2>
      <p className="mt-2">Last updated 30 December 2026.</p>
      <p className="mt-3">
        This policy covers the Solace website and the Solace Calendar and
        Solace Mail apps. Solace is run by Roan van Westerop, the controller
        responsible for your personal data, who you can reach through the
        contact link below. Solace is free to use and has no in-app purchases,
        subscriptions or advertising. The apps require an existing Solace
        account; accounts are created by invitation.
      </p>
    </section>
  );
}

function PrivacyDataUse() {
  return (
    <section id="data-use" aria-labelledby="privacy-data-use">
      <h2
        id="privacy-data-use"
        className="text-base font-semibold text-foreground"
      >
        What Solace processes and why
      </h2>
      <p className="mt-2">
        Solace processes only what it needs to run your account, calendar
        and mailbox. You provide most of it; incoming mail, invitations and
        shared calendars come from the people and services you communicate
        with.
      </p>
      <div className="mt-3 overflow-x-auto rounded-lg border border-border/50">
        <table className="w-full table-fixed text-[13px] leading-5">
          <caption className="sr-only">
            Personal data, purposes and legal bases
          </caption>
          <colgroup>
            <col className="w-[45%]" />
            <col />
          </colgroup>
          <thead>
            <tr className="text-left text-foreground">
              <th scope="col" className="px-3 py-2 font-medium">
                Data
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                Purpose and legal basis
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/30">
            {DATA_USES.map(([data, purpose, basis]) => (
              <tr key={data} className="align-top">
                <th
                  scope="row"
                  className="px-3 py-2 text-left font-medium text-foreground"
                >
                  {data}
                </th>
                <td className="px-3 py-2">
                  {purpose}
                  <span className="mt-1 block text-xs">
                    Legal basis: {basis}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3">
        Solace does not make automated decisions about you that have legal
        or similarly significant effects. The website&apos;s cookies keep you
        signed in and protect sign-in; there are no tracking or advertising
        cookies. Your password is never stored: the website holds it in memory
        only while it opens your encryption keys at sign-in. Your browser keeps
        those keys in its own storage as keys that cannot be exported. Signing
        out removes those keys
        only after Solace confirms that the password-protected key backup holds
        them. The apps keep their
        session in the device&apos;s secure storage.
      </p>
    </section>
  );
}

function PrivacyRights({ contact }: { contact: string | null }) {
  return (
    <section id="contact" aria-labelledby="privacy-contact">
      <h2
        id="privacy-contact"
        className="text-base font-semibold text-foreground"
      >
        Your rights and privacy requests
      </h2>
      <p className="mt-2">
        You can access, correct, export or delete your personal data, restrict
        or object to its processing, and withdraw consent at any time. The apps
        let you edit your profile and settings, turn off notifications and
        delete your account. For anything else,{" "}
        {contact ? (
          <a
            href={contact}
            className="text-accent underline underline-offset-4 cursor-pointer"
          >
            contact Solace privately
          </a>
        ) : (
          "contact Solace through the support page"
        )}
        ; Solace answers within one month. Never send a password, encryption key
        or session token.
      </p>
      <p className="mt-3">
        If you believe your data is mishandled, you can also complain to the
        data protection authority where you live or work.
      </p>
      <p className="mt-3">
        Solace is not intended for children under 16, and accounts are created
        only by invitation.
      </p>
      <p className="mt-3">
        When this policy changes, the date at the top changes. Solace emails
        you before significant changes apply.
      </p>
      <p className="mt-3">
        The{" "}
        <Link
          href={PRODUCT_ROUTES.support}
          className="text-accent underline underline-offset-4 cursor-pointer"
        >
          support page
        </Link>{" "}
        explains account recovery, notification permissions and account
        deletion. Public bug reports should contain no private account, mail or
        calendar content.
      </p>
    </section>
  );
}

const SUBPROCESSORS: ReadonlyArray<readonly [string, string, string]> = [
  [
    "Webdock.io ApS",
    "Denmark (hosting)",
    "Hosts the website, API, databases, mail, profile pictures and notification service. The mail servers send and receive email and log IP and email addresses for delivery.",
  ],
  [
    "Avalanche Systems Inc. (Servury)",
    "Canada (server in the Netherlands)",
    "Hosts the same services as Webdock, on a server with an encrypted disk and encrypted memory.",
  ],
  [
    "BunnyWay d.o.o. (bunny.net)",
    "Slovenia (servers in the Netherlands)",
    "Passes connections to the website, API and mail service on to a server that works. It processes your IP address and the name of the service you open, and cannot read what you send or receive.",
  ],
  [
    "Cloudflare, Inc.",
    "United States (global network)",
    "Provides DNS. Until each service moves to bunny.net, and when bunny.net is unavailable, Cloudflare routes its HTTPS requests and processes your IP address and request data.",
  ],
  [
    "Storj",
    "Distributed storage network",
    "Stores backups for disaster recovery. Solace encrypts the backups before uploading them to Storj.",
  ],
  [
    "650 Industries, Inc. (Expo)",
    "United States",
    "Builds the apps and delivers app updates",
  ],
  [
    "Apple Inc.",
    "United States",
    "Delivers iPhone notifications through the Apple Push Notification service",
  ],
];

function PrivacySubprocessors() {
  return (
    <section id="providers" aria-labelledby="privacy-providers">
      <h2
        id="privacy-providers"
        className="text-base font-semibold text-foreground"
      >
        Subprocessors and sharing
      </h2>
      <p className="mt-2">
        Solace uses these subprocessors to host and deliver the service. They
        process personal data only on Solace&apos;s behalf, including the
        connection metadata needed for routing and security.
      </p>
      <div className="mt-3 overflow-x-auto rounded-lg border border-border/50">
        <table className="w-full table-fixed text-[13px] leading-5">
          <caption className="sr-only">Subprocessors</caption>
          <colgroup>
            <col className="w-[40%]" />
            <col />
          </colgroup>
          <thead>
            <tr className="text-left text-foreground">
              <th scope="col" className="px-3 py-2 font-medium">
                Subprocessor and location
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                Role
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/30">
            {SUBPROCESSORS.map(([name, location, role]) => (
              <tr key={name} className="align-top">
                <th
                  scope="row"
                  className="px-3 py-2 text-left font-medium text-foreground"
                >
                  {name}
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">
                    {location}
                  </span>
                </th>
                <td className="px-3 py-2">{role}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3">
        Each subprocessor works under data processing terms and must protect
        your data at least as well as this policy describes. Transfers to the
        United States rely on the safeguards in those terms, such as Standard
        Contractual Clauses or the EU–U.S. Data Privacy Framework. Solace does
        not sell personal data or share it for advertising.
      </p>
      <p className="mt-3">
        Notification payloads use opaque event or message references; reminder
        titles and mail previews are resolved on your device when possible.
        Solace apps do not send crash or error reports, and there is no
        analytics or tracking. Solace sessions do not store IP addresses or
        user agents.
      </p>
      <p className="mt-3">
        Sending email, accepting invitations or subscribing to external feeds
        also communicates with the recipients, organizers or
        feed providers you choose. Public bug reports you file are posted on
        GitHub; Solace does not send it any account data.
      </p>
      <p className="mt-3">
        When you add to Lists, Solace searches while you type: when you pause,
        the text in the add field goes to IMDb, MyAnimeList, Steam, IGDB and
        BoardGameGeek through Solace, also when you are writing an idea of your
        own. Searching the ideas you already saved happens on your device. Place
        search sends your query and the principal city of your time zone to Apple
        Maps; map previews send the selected coordinates. Where-to-watch lookups
        send the title and your chosen country to JustWatch. These providers see
        Solace&apos;s requests; Solace does not store or log those searches.
      </p>
      <p className="mt-3">
        Some features read public information from other sites through Solace.
        When you see mail from a verified sender whose logo is not built in,
        Solace looks for one at the sender&apos;s domain. When you add a link or
        a search result to Lists, Solace reads its page and picture, and looks
        films, series, anime and games up on IMDb, MyAnimeList, IGDB or
        Wikidata. If you set up Riftbound events in Calendar, Solace asks Riot
        Games for events at the stores you chose, never with your Riot ID.
        These sites see Solace&apos;s requests, not your device or account, and
        Solace keeps no record of who asked.
      </p>
    </section>
  );
}
