// 이미지 다운로드 시 화면 텍스트를 자동 번역하기 위한 서버 전용 프록시 라우트.
// 브라우저에서 바로 translate.googleapis.com 을 호출하면 CORS/차단 이슈가 발생할 수 있어,
// 서버(Vercel 함수)에서 대신 호출해서 결과만 클라이언트로 전달한다.
// 별도의 API 키나 유료 구독 없이 구글 번역의 비공식(무료) 엔드포인트를 사용한다.
// -> 응답 형식이 바뀌거나 일시적으로 차단될 수 있으며, 그런 경우 원문을 그대로 돌려준다.

export const runtime = "nodejs";

const SUPPORTED_TARGETS: Record<string, string> = {
  en: "en",
  zh: "zh-CN",
  vi: "vi",
  my: "my",
};

const MAX_TEXTS_PER_REQUEST = 200;
const MAX_TEXT_LENGTH = 2000;
const CONCURRENCY = 5;

async function translateOne(text: string, targetLang: string): Promise<string> {
  const trimmed = text.trim();
  if (!trimmed) return text;

  const truncated = trimmed.length > MAX_TEXT_LENGTH ? trimmed.slice(0, MAX_TEXT_LENGTH) : trimmed;

  const url =
    "https://translate.googleapis.com/translate_a/single" +
    `?client=gtx&sl=ko&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(truncated)}`;

  try {
    const res = await fetch(url, {
      headers: {
        // 일부 환경에서 UA가 없으면 차단되는 경우가 있어 일반 브라우저 UA를 지정.
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      },
    });

    if (!res.ok) return text;

    const data = (await res.json()) as unknown;
    const segments = Array.isArray(data) ? (data[0] as unknown) : null;

    if (!Array.isArray(segments)) return text;

    const translated = segments
      .map((segment) => (Array.isArray(segment) ? segment[0] : ""))
      .filter((part): part is string => typeof part === "string")
      .join("");

    return translated || text;
  } catch {
    return text;
  }
}

async function translateWithConcurrencyLimit(
  texts: string[],
  targetLang: string,
  limit: number
): Promise<string[]> {
  const results = new Array<string>(texts.length);
  let nextIndex = 0;

  const worker = async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= texts.length) return;
      results[index] = await translateOne(texts[index], targetLang);
    }
  };

  const workers = Array.from({ length: Math.min(limit, texts.length) }, () => worker());
  await Promise.all(workers);

  return results;
}

export async function POST(request: Request) {
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid_json" }, { status: 400 });
  }

  const texts = (body as { texts?: unknown })?.texts;
  const target = (body as { target?: unknown })?.target;

  if (!Array.isArray(texts) || typeof target !== "string") {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }

  const targetLang = SUPPORTED_TARGETS[target];

  if (!targetLang) {
    return Response.json({ error: "unsupported_target" }, { status: 400 });
  }

  const safeTexts = texts
    .slice(0, MAX_TEXTS_PER_REQUEST)
    .map((value) => (typeof value === "string" ? value : ""));

  const translations = await translateWithConcurrencyLimit(safeTexts, targetLang, CONCURRENCY);

  return Response.json({ translations });
}
