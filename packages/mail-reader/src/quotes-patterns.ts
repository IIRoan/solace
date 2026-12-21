const MAX_ATTRIBUTION_LENGTH = 300;
const MAX_SECOND_LINE_LENGTH = 120;
const HEADER_BLOCK_LINES = 10;

const WROTE_AT_END =
  /(?:wrote|writes|schrieb|a écrit|escribió|ha escrito|ha scritto|schreef|escreveu|skrev|napisał(?:\(a\)|a)?|написал(?:\(а\)|а)?|пишет|kirjoitti|yazdı|napsal(?:\(a\)|a)?|írta|έγραψε|写道|寫道|書きました|작성)\s*(?:[:：]|-{2,})\s*$/i;
/** Thunderbird in German, Dutch, Scandinavian and Slavic locales puts the name after the verb. */
const WROTE_BEFORE_NAME = /(?:schrieb|schreef|skrev|napisał(?:\(a\)|a)?|написал(?:\(а\)|а)?)\s[^:：]{1,120}[:：]\s*$/i;
const ATTRIBUTION_LEAD = /^(?:(?:on|am|le|el|il|op|em|den|på|w dniu|dnia|в)\s|\d)/i;
/** Gmail in Dutch, German, Russian or Japanese ends the line with the address instead of a verb. */
const ENDS_WITH_ADDRESS = /@[^\s<>@]+>\s*[:：]\s*$/;
const CLOCK_TIME = /\d{1,2}[:.]\d{2}/;

const SEPARATOR_PHRASES = [
  "original message", "forwarded message", "ursprüngliche nachricht", "weitergeleitete nachricht",
  "message d['’]origine", "message transféré", "mensaje original", "mensaje reenviado",
  "messaggio originale", "messaggio inoltrato", "oorspronkelijk bericht", "doorgestuurd bericht",
  "mensagem original", "mensagem encaminhada", "ursprungligt meddelande", "vidarebefordrat meddelande",
  "oprindelig meddelelse", "videresendt meddelelse", "opprinnelig melding", "videresendt melding",
  "wiadomość oryginalna", "oryginalna wiadomość", "przekazana wiadomość", "исходное сообщение",
  "пересланное сообщение", "元のメッセージ", "転送されたメッセージ", "原始邮件", "转发的邮件", "原始郵件", "轉寄的郵件",
].join("|");
const DASHED_SEPARATOR = new RegExp(`^-{2,}\\s*(?:${SEPARATOR_PHRASES})\\s*-*$`, "i");
const BEGIN_FORWARD =
  /^(?:begin forwarded message|anfang der weitergeleiteten nachricht|début du message réexpédié|inicio del mensaje reenviado|inizio messaggio inoltrato|begin doorgestuurd bericht|início da mensagem reencaminhada|início da mensagem encaminhada|начало переадресованного сообщения)\s*[:：]$/i;
export const RULE_LINE = /^[-_=]{8,}$/;
export const QUOTED_LINE = /^>/;

const FROM = 1;
const DATE = 2;
const SUBJECT = 4;
const HEADER_KEYS: Record<string, number> = {};
for (const key of ["from", "von", "de", "da", "van", "från", "fra", "od", "от", "від", "lähettäjä", "kimden", "差出人", "发件人", "發件人", "寄件者"]) HEADER_KEYS[key] = FROM;
for (const key of [
  "sent", "date", "gesendet", "datum", "envoyé", "enviado", "fecha", "inviato", "data", "verzonden", "skickat", "sendt",
  "dato", "wysłano", "отправлено", "дата", "lähetetty", "tarih", "送信日時", "日付", "发送时间", "發送時間", "日期", "时间", "時間",
]) HEADER_KEYS[key] = DATE;
for (const key of ["subject", "betreff", "objet", "asunto", "oggetto", "onderwerp", "assunto", "ämne", "emne", "temat", "тема", "aihe", "konu", "件名", "主题", "主旨", "主題"]) HEADER_KEYS[key] = SUBJECT;
const HEADER_LINE = new RegExp(`^[*\\s]{0,3}(${Object.keys(HEADER_KEYS).join("|")})[*\\s]{0,3}[:：]`, "i");

/** A line such as "On Tue, 15 Dec 2026 at 09:12, Sam <sam@example.com> wrote:" in any supported language. */
export function isAttribution(text: string): boolean {
  if (text.length > MAX_ATTRIBUTION_LENGTH) return false;
  if (WROTE_AT_END.test(text) || WROTE_BEFORE_NAME.test(text)) return ATTRIBUTION_LEAD.test(text) || /[\d@]/.test(text);
  return ENDS_WITH_ADDRESS.test(text) && CLOCK_TIME.test(text);
}

/** An attribution wrapped over two lines, as plain-text clients do at 72-78 columns. */
export function isWrappedAttribution(first: string, second: string): boolean {
  return ATTRIBUTION_LEAD.test(first) && second.length <= MAX_SECOND_LINE_LENGTH && !isAttribution(first) && isAttribution(`${first} ${second}`);
}

function headerRole(text: string): number {
  const key = HEADER_LINE.exec(text)?.[1]?.toLowerCase();
  return key ? (HEADER_KEYS[key] ?? 0) : 0;
}

/** A forward or original-message separator, or a quoted From/Date/Subject header block, starts at this line. */
export function startsQuotedMessage(texts: (index: number) => string | null, index: number): boolean {
  const first = texts(index);
  if (!first) return false;
  if (DASHED_SEPARATOR.test(first) || BEGIN_FORWARD.test(first)) return true;
  let roles = headerRole(first);
  if (!roles) return false;
  for (let offset = 1; offset < HEADER_BLOCK_LINES; offset++) {
    const text = texts(index + offset);
    if (!text) return false;
    roles |= headerRole(text);
    if (roles === (FROM | DATE | SUBJECT)) return true;
  }
  return false;
}
