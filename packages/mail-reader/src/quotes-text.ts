// Adapted from Aster Mail (github.com/Aster-Privacy/Aster-Mail), Copyright (c) 2026 Aster Communications Inc., AGPL-3.0-or-later; see packages/mail-reader/NOTICE.
const MAX_ATTRIBUTION_LENGTH = 400;
const HEADER_SPAN = 7;

const ATTRIBUTION_VERBS = [
  "wrote",
  "schrieb",
  "a\\s+écrit",
  "escribió",
  "ha\\s+scritto",
  "escreveu",
  "schreef",
  "skrev",
  "kirjoitti",
  "napisał\\(a\\)",
  "napisała",
  "napisał",
  "pisze",
  "пишет",
  "написал\\(а\\)",
  "написала",
  "написал",
  "yazdı",
  "έγραψε",
  "napsal\\(a\\)",
  "napsala",
  "napsal",
  "írta",
  "a\\s+scris",
  "写道",
  "寫道",
  "님이\\s*작성",
].join("|");

const VERB_END = new RegExp(`(?:${ATTRIBUTION_VERBS})\\s*[:：]\\s*$`, "iu");
const ENGLISH_PREFIX = /^On\s/;
const ENGLISH_END = /\b[Ww]rote\s*:\s*$/;
const MID_VERB_PREFIX = /^(?:Am|Op|Den|Dne|På)\s/iu;
const MID_VERB = /\s(?:schrieb|schreef|skrev|napsal(?:\(a\)|a)?)\s/iu;
const ENDS_IN_COLON = /[:：]\s*$/u;
const ATTRIBUTION_PREFIX = /^(?:On|Am|Le|El|Il|Em|Op|Den|W\s+dniu|Dne|Στις)\s/u;
const ATTRIBUTION_DETAIL = /@|\d{1,2}[:.]\d{2}|\b(?:19|20)\d{2}\b/;
const SENTENCE_END = /[.!?]$/;
const FORWARD_INTRO = /^(?:Begin forwarded message:|Forwarded message from\s.*:)$/i;

const FROM_LINE =
  /^\*?(?:From|Von|De|Da|Van|Från|Fra|Od|От|Lähettäjä|Feladó|Kimden|Από|מאת|من|Từ|จาก|发件人|寄件者|差出人|送信者|보낸\s*사람)\s*(?:\*\s*)?[:：]\s*\S/iu;
const DATE_LINE =
  /^\*?(?:Sent|Date|Gesendet|Datum|Envoyé|Enviado|Fecha|Inviato|Data|Verzonden|Skickat|Sendt|Wysłano|Отправлено|Дата|Lähetetty|Päivämäärä|Elküldve|Dátum|Gönderildi|Tarih|Στάλθηκε|Ημερομηνία|发送时间|日期|送信日時|日付|보낸\s*날짜)\s*(?:\*\s*)?[:：]/iu;
const SUBJECT_LINE =
  /^\*?(?:Subject|Betreff|Objet|Asunto|Assunto|Oggetto|Onderwerp|Ämne|Emne|Temat|Тема|Aihe|Tárgy|Konu|Θέμα|主题|主旨|件名|제목)\s*(?:\*\s*)?[:：]/iu;

const LOCALIZED_ORIGINAL =
  /^-{2,}\s*(?:Ursprüngliche Nachricht|Message d'origine|Mensaje original|Messaggio originale|Mensagem original|Oorspronkelijk bericht|Ursprungligt meddelande|Oprindelig meddelelse|Opprinnelig melding|Alkuperäinen viesti|Oryginalna wiadomość|Původní zpráva|Eredeti üzenet|Исходное сообщение|Orijinal ileti)\s*-{2,}$/iu;
const MARKER_LINE = /^-{2,}\s*(?:Original Message|Forwarded message)\s*-{2,}$/i;
const FORWARD_MARKER = /^(?:-{2,}\s*Forwarded message\s*-{2,}|Begin forwarded message:)$/i;
const ORIGINAL_HEADER = /--\s*Original\s+message\s*--/i;
const SEPARATOR_LINE = /^(?:[_\-=—]\s*){8,}$/;
const QUOTE_HEADER = /^(?:On\s.{1,200}?wrote:|-*\s*(?:Original|Forwarded) message\b)/i;

export type QuoteText = { text: string };

export function isQuotedLine(text: string): boolean {
  return text.startsWith(">");
}

function isEnglishAttribution(text: string): boolean {
  return ENGLISH_PREFIX.test(text) && ENGLISH_END.test(text.slice(4));
}

function hasMidVerb(text: string): boolean {
  const prefix = MID_VERB_PREFIX.exec(text);
  return prefix !== null && ENDS_IN_COLON.test(text) && MID_VERB.test(text.slice(prefix[0].length));
}

/** A line that credits a quote with enough detail (address, time or year) to stand on its own. */
export function isAttributionText(text: string): boolean {
  if (!text || text.length > MAX_ATTRIBUTION_LENGTH || isQuotedLine(text)) return false;
  if (isEnglishAttribution(text)) return true;
  return (hasMidVerb(text) || VERB_END.test(text)) && ATTRIBUTION_DETAIL.test(text);
}

export function isSeparatorText(text: string): boolean {
  return SEPARATOR_LINE.test(text);
}

export function isMarkerText(text: string): boolean {
  return MARKER_LINE.test(text) || LOCALIZED_ORIGINAL.test(text);
}

export function isBoilerplateText(text: string): boolean {
  return !text || isSeparatorText(text) || isMarkerText(text);
}

/** A line right above a quote element only needs to read like an attribution or a forward marker. */
export function introducesQuote(text: string): boolean {
  if (!text || text.length > MAX_ATTRIBUTION_LENGTH || isQuotedLine(text)) return false;
  return (
    isAttributionText(text) ||
    hasMidVerb(text) ||
    (VERB_END.test(text) && ATTRIBUTION_PREFIX.test(text)) ||
    FORWARD_INTRO.test(text) ||
    isMarkerText(text)
  );
}

/** Text that opens a quoted mail's header block, such as the line under a ruled separator. */
export function startsQuoteHeader(text: string): boolean {
  return QUOTE_HEADER.test(text) || FROM_LINE.test(text);
}

export function startsWithFromHeader(text: string): boolean {
  return FROM_LINE.test(text);
}

/** A localized "-- Original message --" line or text holding one. */
export function isOriginalHeader(text: string): boolean {
  return ORIGINAL_HEADER.test(text) || isMarkerText(text);
}

export function wrapsIntoAttribution(text: string, next: string | undefined): boolean {
  if (!next || isQuotedLine(next)) return false;
  if (!ATTRIBUTION_PREFIX.test(text) || SENTENCE_END.test(text)) return false;
  return isAttributionText(`${text} ${next}`);
}

export function isLocalizedOriginal(text: string): boolean {
  return LOCALIZED_ORIGINAL.test(text);
}

export function endsWithAttributionVerb(text: string): boolean {
  return text.length <= MAX_ATTRIBUTION_LENGTH && VERB_END.test(text);
}

function hasFieldsAfter(lines: QuoteText[], index: number, fields: RegExp[]): boolean {
  const window = lines.slice(index + 1, index + 2 + HEADER_SPAN);
  return fields.every((field) => window.some((line) => field.test(line.text)));
}

/** A From line followed closely by date and subject lines, as Outlook and most clients quote a mail. */
export function isHeaderBlock(lines: QuoteText[], index: number): boolean {
  return FROM_LINE.test(lines[index].text) && hasFieldsAfter(lines, index, [DATE_LINE, SUBJECT_LINE]);
}

/** A forward marker, or an English original-message marker over a From and Subject header. */
export function isForwardMarker(lines: QuoteText[], index: number): boolean {
  const text = lines[index].text;
  if (FORWARD_MARKER.test(text)) return true;
  return MARKER_LINE.test(text) && hasFieldsAfter(lines, index, [FROM_LINE, SUBJECT_LINE]);
}
