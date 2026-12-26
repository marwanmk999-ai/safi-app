// بوابة صافي: تقرر أي رسالة تصل إلى الموديل وأيها تُرفض قبله.
// بلا أي import عن قصد: الملف نفسه، حرفًا بحرف، يعمل على خادم الماك وعلى خادم التلفون
// (supabase/functions/parse-transaction/gate.ts). أي تعديل هنا يُنسخ هناك، والاختبار يتأكد.

// ── §4.1 Normalize: أرقام هندية/فارسية → لاتينية، تشكيل، فواصل ──────────────
const AR_DIGITS: Record<string, string> = {
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
  "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
  // الأرقام الفارسية تظهر أحيانًا في رسائل بعض البنوك
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4",
  "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
  "٫": ".", // الفاصلة العشرية العربية
  "٬": ",", // فاصلة الآلاف العربية
}

/** ينظّف الحروف ويُبقي نهايات الأسطر، لأن isOtp تقرأ الرسالة سطرًا سطرًا. */
const cleanLines = (s: string): string =>
  s
    // بعض البنوك ترسل الحروف بأشكال العرض (U+FE70…) فلا تطابق شيئًا. لا نمسّ غيرها: "45.00¹" تصير 45.001
    .replace(/[\uFB50-\uFDFF\uFE70-\uFEFE\uFF01-\uFFEE]+/g, (shapes) => shapes.normalize("NFKC"))
    .replace(/[٠-٩۰-۹٫٬]/g, (c) => AR_DIGITS[c] ?? c)
    .replace(/\u200B/g, " ") // مسافة بلا عرض: "for\u200BOTP"
    // علامات الاتجاه الخفية تقطع «رمز التحقق» دون أن تُرى، وقد تكون الفاصل الوحيد بعد رقم
    .replace(/(?<=\d)\p{Cf}+(?=[\p{L}\d])|(?<=\p{L})\p{Cf}+(?=\d)/gu, " ")
    .replace(/\p{Cf}/gu, "")
    .replace(/[\u064B-\u065F\u0670]/g, "") // تشكيل
    .replace(/\u0640/g, "") // تطويل
    .replace(/[^\S\n]+/g, " ")

export const normalize = (s: string): string => cleanLines(s).replace(/\s+/g, " ").trim()

// ── فحص أولي رخيص: هل يشبه معاملة أصلًا؟ (§4.1) ─────────────────────────────
// تحذير من خطأ في regex الـspec الأصلي: النقطة اختيارية في رموز العملات
// (`د\.?\s?ك`)، فكانت تطابق حرفَي «دك» داخل أي كلمة — «موعـدك» — و«رق» داخل
// «الشـرق» و«ورقة». أي رسالة عادية فيها رقم وكلمة كهذه كانت ستُرسَل إلى الموديل،
// ما يكسر وعد «النص غير المالي لا يغادر الجهاز» (§7). الحل: حدود حروف حقيقية.
const MONEY_WORDS =
  /(خصم|شراء|سحب|حوالة|تحويل|دفع|مشتريات|بطاقة|رصيدك|POS|debit|purchase|payment|transfer|withdraw)/iu
const CURRENCY_CODES = /\b(QAR|SAR|JOD|AED|EGP|KWD|BHD|OMR|USD|EUR)\b/iu
// رموز العملات العربية: يجب ألا يسبقها أو يتبعها حرف (وإلا فهي جزء من كلمة أخرى)
const CURRENCY_AR =
  /(?<!\p{L})(?:ر\.?\s?ق|ر\.?\s?س|ر\.?\s?ع|د\.?\s?أ|د\.?\s?إ|د\.?\s?ك|د\.?\s?ب|ج\.?\s?م)(?!\p{L})/u

export const looksFinancial = (t: string): boolean =>
  /\d/.test(t) && (MONEY_WORDS.test(t) || CURRENCY_CODES.test(t) || CURRENCY_AR.test(t))

// ── رفض رسائل الرمز (OTP) فورًا، قبل أي نداء للموديل ────────────────────────
// مهم: رسائل التحقق ثلاثية الأبعاد (3-D Secure) تحوي مبلغًا واسم تاجر وكلمة
// "شراء"، فتمرّ من looksFinancial. لا بد من بوابة صريحة قبلها — وإلا سُجّلت
// عمليات لم تكتمل أصلًا، وغادر الرمز الجهاز.
//
// لكن البنوك تذيّل رسائل الخصم الحقيقية بتحذير («لا تشارك رمز التحقق مع أحد»)، فذكر
// الرمز وحده لا يكفي للرفض. نحذف التحذير أولًا، ثم نرفض الرسالة إن:
//   ١. بقي فيها اسم رمز، أو كلمة رمز وطلب موافقة في جملة واحدة: فهي عن الرمز نفسه.
//   ٢. أو كان التحذير وحده يذكر الرمز، وبقي أي أثر له: كلمة رمز، أو طلب موافقة،
//      أو رقم بطول رمز لا نعرف معناه.
// عند الشك نرفض: ضياع عملية أهون من تسريب رمز.
const NAMES_IN_WARNINGS = [
  String.raw`\botp|one[-\s]?time\s*(?:password|code|pin)|(?:verification|security)\s*code`,
  String.raw`(?:رمز|كود)\s*(?:ال)?(?:تحقق|ت[أا]كيد)|رمز\s*(?:ال)?(?:[أا]مان|دخول|سري|مرور|لمرة)|كلمة\s*(?:ال)?(?:مرور|سر)`,
].join("|")
const CODE_NAME = new RegExp(
  [
    NAMES_IN_WARNINGS,
    // الكلمتان في سطر واحد: "ATM withdrawal\nCode: 315842" ليست اسم رمز، ولا "Use code SAVE20"
    String.raw`\bpass\s?code|(?:activation|login|access|withdrawal|authentication) *code|secure *code(?! *(?:[.,\n]|$))|\byour\s+code|\buse\s+(?:(?:this|the)\s+code|code\W{0,3}\d)`,
    String.raw`رمزك|رمز *(?:ال)?(?:مؤقت|تفعيل|توثيق|سحب|مصادقة)|السري\s*(?:المؤقت|لمرة)|رمز\s*شراء|رقم\s*(?:ال)?تحقق`,
    // رقم البطاقة السري نفسه. أما "PIN purchase card: 4417" و«رسوم إصدار رقم سري» فعمليات عادية
    String.raw`(?:\bpin\b|الرقم\s*السري)(?:\s*:|[^.,،!؟?\d\n]{0,40}(?:\bis\b|هو)\s*:?)\s*\d{4}`,
  ].join("|"),
  "iu",
)
// أضعف من الاسم: تَرِد في خصم عادي ("Auth code 315842")، فلا تكفي وحدها
// وليس منها: رمز QR والباركود، ولا «رمزي» و«الدوسري» و«كودو» و«سري لانكا»
const CODE_WORD =
  /(?<!\b(?:qr|bar) ?)code|\bpin\b|password|رمز(?!ي| *(?:qr|الاستجابة))|(?<!بار)كود(?!و)|(?<!\p{L})(?:ال)?سري(?!\p{L}| *لانك)|رقم\s*(?:ال)?(?:ت[أا]كيد|تفعيل|مؤقت)/iu
const APPROVAL_REQUEST =
  /\bto\s+(?:approve|confirm|complete|verify|authori[sz]e)\b|\benter\b|(?<!\p{L})ل(?:ت[أا]كيد|[إا]تمام|لموافقة)|[أا]دخل|[إا]دخال/iu
// "Use it to approve"، «أدخله»: طلب يعود على رمز في جملة سابقة
const USE_IT = /\b(?:use|enter)\s+(?:it|this)\b|(?:[أا]دخل|استخدم)ه(?!\p{L})/iu

const asksToUseCode = (t: string): boolean =>
  t.split(/(?<=[.!؟?])\s/).some((sentence) => CODE_WORD.test(sentence) && APPROVAL_REQUEST.test(sentence)) ||
  (CODE_WORD.test(t) && USE_IT.test(t))

// تحذير تُذيَّل به رسائل الرموز، فالأرجح أن الرمز في الرسالة نفسها
const CODE_WARNING = String.raw`do\s*not\s*share|لا\s*(?:تشارك|تفصح|تعط(?!ل))|(?:never|don['’]?t)\s+share\s+this\s+code|مشاركة\s*(?:هذا\s+)?(?:الرمز|الكود)`
// «لا تقم بمشاركة»، "never disclose"، «لن يطلب منك البنك»، «احذر من مشاركة»
const DO_NOT_SHARE = String.raw`(?:\b(?:don['’]?t|never|not|no\s+(?:one|bank)|avoid|refrain|beware)|(?<!\p{L})[وفب]?(?:لا|لن|عدم|[إا]حذر|تجنب))\D{0,40}?(?:shar|disclos|reveal|divulg|giv|provid|send|tell|ask|request|call|شارك|فصح|فصاح|فشاء|كشف|تعط|عطاء|زود|طلب|س[أا]ل)`
// أو جملة تصف الرمز بالسرية أو تنصح بحفظه: "Your OTP is confidential"، «حافظ على رمزك السري»
const WARNING = new RegExp(
  DO_NOT_SHARE + String.raw`|confidential|\bsecret\b|\bprivate\b|\b(?:keep|protect)\b|\bfraud|سرية|حافظ|احتفظ`,
  "iu",
)
// تحذير ملتصق بعملية في الجملة نفسها: ينتهي عند «مع أحد» أو عند أول رقم
const WARNING_PART = new RegExp(
  DO_NOT_SHARE + String.raw`\D*?(?:(?:with|to)\s+any\p{L}*|(?:مع|ل)\s?[أا](?:حد|ي\s+\p{L}+)|(?=[\d*]|$))`,
  "giu",
)
const MENTIONS_WARNED_CODE = new RegExp(`${NAMES_IN_WARNINGS}|${CODE_WARNING}`, "iu")

/** الفاصل "|" يمنع التصاق ما حول المحذوف. */
const dropWarning = (sentence: string): string => {
  const isWarning = WARNING.test(sentence) && (MENTIONS_WARNED_CODE.test(sentence) || CODE_WORD.test(sentence))
  if (!isWarning) return sentence
  return /\d/.test(sentence) ? sentence.replace(WARNING_PART, " | ") : "|"
}
const withoutWarnings = (t: string): string =>
  t
    .split("\n")
    .map((line) => line.split(/(?<=[.!؟?]) /).map(dropWarning).join(" "))
    .join("\n")

const CURRENCY = String.raw`(?:(?<![a-z])(?:QAR|QR|SAR|SR|JOD|JD|AED|Dhs?|EGP|LE|KWD|BHD|OMR|USD|EUR|GBP|JPY|INR|Rs|TRY(?! again)|LBP)(?![a-z])\.?|${CURRENCY_AR.source}\.?|(?:ر[يی]ال|درهم|دينار|جني[هة]|دولار|لير)\p{L}*|\p{Sc})`
const AMOUNT = String.raw`\d+(?:[.,]\d+)*`
// أسماء ما يُرقَّم. أي اسم آخر ("verification number"، «رقم المصادقة») قد يكون الرمز نفسه
const REFERENCE = String.raw`(?:ref(?:erence)?|invoice|receipt|order|booking|bill|policy|cheque|customer|ticket|tracking|transaction|txn|trx)`
// هذه تحتاج كلمة «رقم» معها: "account no. 12345678"، أما "account 640275" فقد يكون الرمز
const NUMBERED = String.raw`(?:account|acct|a\/?c|mobile|phone|service|loan|trace|fine) *(?:no|number)`
const REFERENCE_AR = String.raw`(?:مرجع|عملي|فاتور|طلب|حوال|حجز|مشترك|عميل|معامل|مخالف|شحن|تتبع|[إا]يصال|عقد|حساب|قرض|شيك|خدمة|جوال)`
const PHONE = String.raw`(?:(?:\+?\d{1,3}|0\d{1,4}|1\d{3})(?:[ -]\d{2,4}){2}|\d{3,4}[ -]\d{4,5}|\d{4,14})(?!\d)`
const DAY = String.raw`(?:0?[1-9]|[12]\d|3[01])`
const MONTH = String.raw`(?:0?[1-9]|1[0-2])`
const MONTH_NAME = String.raw`(?<!\p{L})(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|spring|summer|fall|autumn|winter|q[1-4]|يناير|فبراير|مارس|[أإا]بريل|مايو|يونيو|يوليو|[أا]غسطس|سبتمبر|[أا]كتوبر|نوفمبر|ديسمبر|(?:كانون|تشرين) ال\p{L}+|شباط|آذار|نيسان|أيار|حزيران|تموز|آب|أيلول)(?!\p{L})`
const YEAR = String.raw`20[2-3]\d`

// بالترتيب: المبلغ أخيرًا، لأن "card 1234 QAR 2500" تلتبس قبل حذف رقم البطاقة
const KNOWN_NUMBERS = [
  // بطاقة مخفية الأرقام: ****1234، XXXX 1234، 541234******1234، ...1234، 1234*
  String.raw`(?:\d{4,8})?(?:(?:(?<!\p{L})xx+|[*•]{2,}|\.{3,})[ -]?|\*)\d{4}(?![\d*])|(?<![\d*])\d{4}\*+`,
  String.raw`(?:digits|[أا]رقام) *:? *\d{4}(?!\d)`,
  // بطاقة أو حساب بالاسم: «بطاقتك 1234»، «بطاقتك الذهبية 1234»، «المنتهية ب 1234»، "card (ending with 1234)"
  // أما «سحب بدون بطاقة 7406» فالرقم فيها هو الرمز
  String.raw`(?:(?<!\bwithout(?: \p{L}+){0,2} )(?:card|\b(?:account|acct|a\/?c|visa|amex))(?:[ (]*(?:end\p{L}*|with|in))*|(?<!(?:بدون|بلا) (?:ال)?)(?:بطاق|حساب|فيزا|مدى|ماستر ?كارد)\p{L}{0,8}(?:(?: \p{L}{1,12}){0,4}(?<=ية|ائتمان|مباشر|صراف|آلي|جاري|توفير))?|نتهي\p{L}{0,3}(?: *ب(?:ال)?(?:رقم)?)?) *(?:(?:no|number)\b\.?|رقم)? *[:;#(-]? *\d{4}(?!\d)`,
  // رقم له اسم: "Ref: SHM-2026-8041"، "Customer no. 123456"، «رقم المشترك 123456»، «الفاتورة رقم 123456»
  String.raw`(?:\b${REFERENCE}\b\.?(?: *(?:id|no|number)\b\.?)?|\b${NUMBERED}\b\.?|مرجع\p{L}*(?: \p{L}+)?|فاتورة|[إا]يصال|شيك|(?<!\p{L})رقم +(?:ال)?${REFERENCE_AR}\p{L}*|(?:${REFERENCE_AR}\p{L}*|فاتورة \p{L}+) +رقم) *(?:is\b)? *[:#-]? *(?=[a-z\/-]*\d)[a-z\d\/-]{4,}`,
  // هاتف، بعد كلمة تدل عليه أو بمفتاح دولي
  String.raw`(?:\b(?:call|contact|dial|tel|helpline|queries)\b|[إا]تصا?ل|تواصل|استفسار|اعتراض|مساعدة|شكاوى|بلاغ|هاتف|الساخن)[^\d\n.!؟?]{0,40}${PHONE}|\+\d(?:[ -]?\d){9,11}(?![ -]?\d)`,
  // طرفا التحويل، بطاقة أو هاتف: «من:7079 الى:1000»، "to 55123456"
  String.raw`(?:\b(?:from|to|by|for)|(?<!\p{L})(?:من|[إا]لى(?: رقم)?|عبر|ل(?:لرقم)?)) ?:? ?(?:\d{4,5}|\d{8})(?!\d)`,
  // تاريخ: 14/07/2026، 14-Jul-2026، 07/2026، 2026-07-14، 20260714، 14072026، "14 July 2026"، "July 14, 2026"
  // أما سنة وحدها (2031) فقد تكون الرمز
  String.raw`(?<![\d.])(?:${DAY}[\/.-])?(?:${MONTH}|${MONTH_NAME})[\/.-]${YEAR}(?!\d)|(?<!\d)${YEAR}[\/-]${MONTH}[\/-]${DAY}(?!\d)|(?<!\d)(?:20[2-3]\d[01]\d[0-3]\d|[0-3]\d[01]\d20[2-3]\d)(?!\d)`,
  String.raw`${MONTH_NAME}\.?,? (?:${DAY}(?:st|nd|rd|th)?,? )?${YEAR}(?!\d)`,
  // رصيد
  String.raw`(?:\bbal(?:ance)?\b|رصيد|المتبقي|المتاح)[^\d\n.!؟?]{0,20}${AMOUNT}`,
  // مبلغ. وإن أحاط بالعملة رقمان فأيهما المبلغ؟ لا نحذف شيئًا، إلا إن كان الثاني تاريخًا
  String.raw`(?<!\d ?)${CURRENCY} *[:=-]? *${AMOUNT}|${AMOUNT} *${CURRENCY}(?![ .:(-]*\d(?!\d?[\/:-]\d))`,
].map((source) => new RegExp(source, "giu"))

// بطول رمز: 8891، 889-123، أو متباعد «8 8 9 1». لا يشمل كسور المبالغ (1250.50)
const MAYBE_CODE =
  /(?<!\d[.,]?|[a-z])\d{4,8}(?![.,]?\d)|(?<!\d-?)\d{3}-\d{3}(?!-?\d)|(?<!\d[.,:\/-]?)(?=(?:\d ?){4})\d{1,3}(?: \d{1,3})+(?![.,:\/-]?\d)/iu

export const isOtp = (message: string): boolean => {
  const t = cleanLines(message)
  const rest = withoutWarnings(t)
  if (CODE_NAME.test(rest) || asksToUseCode(rest)) return true

  if (!MENTIONS_WARNED_CODE.test(t)) return false
  if (CODE_WORD.test(rest) || APPROVAL_REQUEST.test(rest)) return true
  return MAYBE_CODE.test(KNOWN_NUMBERS.reduce((left, known) => left.replace(known, " | "), rest))
}
