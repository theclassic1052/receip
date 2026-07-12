/**
 * 선우컴퓨터 전자세금계산서 발행 프록시 (Cloudflare Worker)
 * ------------------------------------------------------
 * 이 워커는 GitHub Pages에 올라가는 정적 프론트엔드 대신
 * 볼타(bolta.io) API 키와 Anthropic API 키를 서버 측 비밀(secret)로 보관하고,
 * 프론트엔드는 이 워커의 주소만 호출합니다.
 *
 * 필요한 secret (배포 후 `wrangler secret put 이름` 으로 설정):
 *   BOLTA_API_KEY          예: live_xxxxx 또는 test_xxxxx (볼타 개발자센터 발급)
 *   BOLTA_SUPPLIER_KEY      예: SupplierKey_xxxxx (볼타 "공급자 등록" API로 발급받은 값)
 *   ANTHROPIC_API_KEY       사업자등록증/명함 사진 OCR용 (console.anthropic.com 발급)
 *   APP_TOKEN               프론트엔드 <-> 워커 사이의 공유 비밀번호 (임의 문자열)
 *   SUPPLIER_MANAGER_EMAIL  공급자 담당자 이메일 (볼타 발행 API 필수 항목)
 *   ALLOWED_ORIGIN          프론트엔드가 호스팅되는 origin (예: https://xxx.github.io) - 선택
 *
 * KV 네임스페이스 바인딩(wrangler.toml에서 설정):
 *   CLIENTS  - 거래처(공급받는자) 목록 저장용
 *
 * ⚠️ 반드시 확인할 것:
 *   - /api/amend 는 볼타의 "수정발행 - 공급가액 변동" 엔드포인트를 감싸고 있습니다.
 *     문서(https://docs.bolta.io/api-reference)의 최신 요청 스펙과 다를 수 있으니
 *     테스트 키로 먼저 검증한 뒤 라이브 키로 전환하세요.
 */

const BOLTA_BASE = "https://xapi.bolta.io";

// Anthropic 연결 진단: 이미지 없이 아주 작은 텍스트 요청을 보내 상태를 확인한다.
async function handleHealth(env, cors) {
  const result = {
    secrets: {
      BOLTA_API_KEY: !!env.BOLTA_API_KEY,
      BOLTA_SUPPLIER_KEY: !!env.BOLTA_SUPPLIER_KEY,
      ANTHROPIC_API_KEY: !!env.ANTHROPIC_API_KEY,
      APP_TOKEN: !!env.APP_TOKEN,
      SUPPLIER_MANAGER_EMAIL: !!env.SUPPLIER_MANAGER_EMAIL,
      CLIENTS_KV: !!env.CLIENTS,
    },
  };

  if (env.ANTHROPIC_API_KEY) {
    try {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": env.ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "claude-sonnet-5",
          max_tokens: 10,
          messages: [{ role: "user", content: "hi" }],
        }),
      });
      const bodyText = await res.text();
      result.anthropic = {
        status: res.status,
        ok: res.ok,
        bodyPreview: bodyText.slice(0, 300),
      };
    } catch (e) {
      result.anthropic = { fetchError: String(e) };
    }
  } else {
    result.anthropic = { skipped: "ANTHROPIC_API_KEY 미설정" };
  }

  if (env.BOLTA_API_KEY) {
    try {
      // 일부러 빈 본문을 보내 볼타가 정상적으로 JSON 에러({code,message})를 돌려주는지 확인
      const r = await boltaFetch(env, "/v1/taxInvoices/issue", {
        method: "POST",
        body: JSON.stringify({}),
      });
      result.bolta = { status: r.status, data: r.data };
    } catch (e) {
      result.bolta = { fetchError: String(e) };
    }
  } else {
    result.bolta = { skipped: "BOLTA_API_KEY 미설정" };
  }

  // 외부 연결 자체 진단: 어느 단계에서 막히는지 판별
  result.connectivity = {};
  try {
    const r1 = await fetch("https://example.com/");
    const t1 = await r1.text();
    result.connectivity.exampleGet = { status: r1.status, bodyLength: t1.length };
  } catch (e) { result.connectivity.exampleGet = { fetchError: String(e) }; }

  try {
    const r2 = await fetch("https://postman-echo.com/post", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ping: "pong" }),
    });
    const t2 = await r2.text();
    result.connectivity.echoPost = { status: r2.status, bodyPreview: t2.slice(0, 200) };
  } catch (e) { result.connectivity.echoPost = { fetchError: String(e) }; }

  if (env.ANTHROPIC_API_KEY) {
    try {
      const r3 = await fetch("https://api.anthropic.com/v1/models", {
        headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      });
      const t3 = await r3.text();
      result.connectivity.anthropicGet = { status: r3.status, bodyPreview: t3.slice(0, 150) };
    } catch (e) { result.connectivity.anthropicGet = { fetchError: String(e) }; }
  }

  return json(result, 200, cors);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const cors = corsHeaders(env);

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: cors });
    }

    // 진단용: 브라우저에서 /api/health 접속만 하면 Anthropic 연결 상태를 바로 확인
    if (url.pathname === "/api/health") {
      return await handleHealth(env, cors);
    }

    // 프론트엔드 <-> 워커 사이 간단한 공유 비밀번호 체크 (무단 호출 방지)
    const appToken = request.headers.get("X-App-Token");
    if (!env.APP_TOKEN || appToken !== env.APP_TOKEN) {
      return json({ error: "unauthorized", message: "X-App-Token이 올바르지 않습니다." }, 401, cors);
    }

    try {
      if (url.pathname === "/api/issue" && request.method === "POST") {
        return await handleIssue(request, env, cors);
      }
      if (url.pathname === "/api/bulk" && request.method === "POST") {
        return await handleBulk(request, env, cors);
      }
      if (url.pathname === "/api/amend" && request.method === "POST") {
        return await handleAmend(request, env, cors);
      }
      if (url.pathname === "/api/ocr" && request.method === "POST") {
        return await handleOcr(request, env, cors);
      }
      if (url.pathname === "/api/clients") {
        return await handleClients(request, env, cors);
      }
      if (url.pathname === "/api/invoice" && request.method === "GET") {
        return await handleLookup(request, env, cors);
      }
      return json({ error: "not_found" }, 404, cors);
    } catch (err) {
      return json({ error: "server_error", message: String(err && err.stack || err) }, 500, cors);
    }
  },
};

function corsHeaders(env) {
  return {
    "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
    "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-App-Token",
  };
}

function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
  });
}

// 공급자 정보 고정 (선우컴퓨터 사업자등록증 기준, 등록번호 128-27-25887)
function fixedSupplier(env) {
  return {
    identificationNumber: "1282725887",
    taxRegistrationId: null,
    organizationName: "선우컴퓨터",
    representativeName: "박상현",
    address: "경기도 파주시 조리읍 봉천로 1, 나동 106호(태양상가)",
    businessType: "서비스업",
    businessItem: "컴퓨터 및 주변기기 수리업",
    manager: {
      email: env.SUPPLIER_MANAGER_EMAIL || "bmask7@hometax.go.kr",
      name: "박상현",
      telephone: null,
    },
  };
}

function boltaAuthHeaders(env) {
  return {
    Authorization: "Basic " + btoa(env.BOLTA_API_KEY + ":"),
    "Supplier-Key": env.BOLTA_SUPPLIER_KEY,
    "Content-Type": "application/json",
  };
}

const DEFAULT_MEMO = "농협 217046-56-036735 박상현";

function buildIssuePayload(env, body) {
  return {
    date: body.date,
    purpose: body.purpose === "CLAIM" ? "CLAIM" : "RECEIPT",
    supplier: fixedSupplier(env),
    supplied: body.supplied,
    items: body.items,
    description: body.description && body.description.trim() ? body.description : DEFAULT_MEMO,
  };
}

async function boltaFetch(env, path, options) {
  const res = await fetch(`${BOLTA_BASE}${path}`, {
    ...options,
    headers: boltaAuthHeaders(env),
  });
  const rawBody = await res.text();
  let data;
  try {
    data = JSON.parse(rawBody);
  } catch (e) {
    data = {
      error: "bolta_bad_response",
      status: res.status,
      contentType: res.headers.get("content-type"),
      cfRay: res.headers.get("cf-ray"),
      bodyPreview: rawBody.slice(0, 500),
    };
  }
  return { status: res.status, ok: res.ok, data };
}

async function handleIssue(request, env, cors) {
  const body = await request.json();
  const payload = buildIssuePayload(env, body);
  const r = await boltaFetch(env, "/v1/taxInvoices/issue", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return json(r.data, r.status, cors);
}

async function handleBulk(request, env, cors) {
  const { invoices } = await request.json();
  if (!Array.isArray(invoices) || invoices.length === 0) {
    return json({ error: "invalid_request", message: "invoices 배열이 필요합니다." }, 400, cors);
  }
  if (invoices.length > 100) {
    return json({ error: "too_many", message: "한 번에 최대 100건까지 처리합니다." }, 400, cors);
  }

  const results = [];
  for (const inv of invoices) {
    const payload = buildIssuePayload(env, inv);
    try {
      const r = await boltaFetch(env, "/v1/taxInvoices/issue", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      results.push({ ok: r.ok, status: r.status, data: r.data, supplied: inv.supplied && inv.supplied.organizationName });
    } catch (e) {
      results.push({ ok: false, error: String(e), supplied: inv.supplied && inv.supplied.organizationName });
    }
    // 볼타 서버에 대한 과도한 연속 호출을 피하기 위한 짧은 텀
    await new Promise((r) => setTimeout(r, 300));
  }
  return json({ results }, 200, cors);
}

// ⚠️ 공급가액 변동 수정발행 - 최신 스펙을 반드시 재확인 후 사용하세요.
async function handleAmend(request, env, cors) {
  const body = await request.json();
  const payload = {
    date: body.date, // 원 세금계산서 작성일자
    supplier: fixedSupplier(env),
    supplied: body.supplied,
    items: body.items, // 증감분만 (+ 또는 -) 전달
  };

  const res = await fetch(`${BOLTA_BASE}/v1/taxInvoices/amend/changeSupplyCost`, {
    method: "POST",
    headers: boltaAuthHeaders(env),
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  return json(data, res.status, cors);
}

async function handleLookup(request, env, cors) {
  const url = new URL(request.url);
  const issuanceKey = url.searchParams.get("issuanceKey");
  if (!issuanceKey) return json({ error: "issuanceKey 필요" }, 400, cors);

  const res = await fetch(`${BOLTA_BASE}/v1/taxInvoices/${encodeURIComponent(issuanceKey)}`, {
    method: "GET",
    headers: boltaAuthHeaders(env),
  });
  const data = await res.json().catch(() => ({}));
  return json(data, res.status, cors);
}

// 사업자등록증 / 명함 사진 -> Claude Vision으로 필드 자동 추출
async function handleOcr(request, env, cors) {
  if (!env.ANTHROPIC_API_KEY) {
    return json({ error: "ocr_not_configured", message: "ANTHROPIC_API_KEY가 설정되지 않았습니다." }, 500, cors);
  }
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ error: "bad_request", message: "사진 데이터 전송이 중간에 끊겼습니다. 와이파이가 안정적인 곳에서 다시 시도해주세요." }, 400, cors);
  }
  const { imageBase64, mediaType } = body;
  if (!imageBase64) return json({ error: "imageBase64 필요" }, 400, cors);

  const prompt = `다음은 사업자등록증 또는 명함 사진입니다. 아래 JSON 스키마 형식으로만 답하세요.
설명, 인사말, 마크다운 코드블록 없이 순수 JSON 객체만 출력하세요.
{
  "identificationNumber": "사업자등록번호 10자리 숫자(하이픈 제외), 못 읽으면 null",
  "organizationName": "상호명, 못 읽으면 null",
  "representativeName": "대표자명, 못 읽으면 null",
  "address": "사업장 주소, 못 읽으면 null",
  "businessType": "업태, 못 읽으면 null",
  "businessItem": "종목, 못 읽으면 null",
  "email": "이메일 주소, 없으면 null",
  "phone": "전화번호, 없으면 null"
}`;

  let anthropicRes;
  try {
    console.log("OCR request: imageBase64 length =", imageBase64.length, "mediaType =", mediaType);
    anthropicRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "claude-sonnet-5",
        max_tokens: 500,
        messages: [
          {
            role: "user",
            content: [
              { type: "image", source: { type: "base64", media_type: mediaType || "image/jpeg", data: imageBase64 } },
              { type: "text", text: prompt },
            ],
          },
        ],
      }),
    });
  } catch (e) {
    return json({ error: "anthropic_fetch_failed", message: "Anthropic 서버 연결 실패: " + String(e) }, 502, cors);
  }

  const rawBody = await anthropicRes.text();
  console.log("Anthropic response status:", anthropicRes.status, "content-length header:", anthropicRes.headers.get("content-length"), "content-type:", anthropicRes.headers.get("content-type"), "bodyLength:", rawBody.length);
  let data;
  try {
    data = JSON.parse(rawBody);
  } catch (e) {
    return json({ error: "anthropic_bad_response", status: anthropicRes.status, bodyPreview: rawBody.slice(0, 500) }, 502, cors);
  }
  if (!anthropicRes.ok) {
    return json({ error: "anthropic_error", status: anthropicRes.status, detail: data }, 502, cors);
  }
  const textBlock = (data.content || []).find((c) => c.type === "text");
  const raw = textBlock ? textBlock.text : "{}";
  let parsed = null;
  try {
    parsed = JSON.parse(raw.replace(/```json|```/g, "").trim());
  } catch (e) {
    // 파싱 실패 시 원문을 그대로 반환하여 프론트에서 수동 확인 가능하도록 함
  }
  return json({ parsed, raw }, 200, cors);
}

// 거래처(공급받는자) 관리 - Cloudflare KV에 JSON 배열로 저장
async function handleClients(request, env, cors) {
  if (!env.CLIENTS) {
    return json({ error: "kv_not_configured", message: "CLIENTS KV 네임스페이스가 바인딩되지 않았습니다." }, 500, cors);
  }

  if (request.method === "GET") {
    const list = (await env.CLIENTS.get("all", { type: "json" })) || [];
    return json({ clients: list }, 200, cors);
  }

  if (request.method === "POST" || request.method === "PUT") {
    const client = await request.json();
    if (!client.organizationName || !client.identificationNumber) {
      return json({ error: "invalid_request", message: "organizationName, identificationNumber는 필수입니다." }, 400, cors);
    }
    const list = (await env.CLIENTS.get("all", { type: "json" })) || [];
    client.id = client.id || crypto.randomUUID();
    const idx = list.findIndex((c) => c.id === client.id);
    if (idx >= 0) list[idx] = client;
    else list.push(client);
    await env.CLIENTS.put("all", JSON.stringify(list));
    return json({ ok: true, client }, 200, cors);
  }

  if (request.method === "DELETE") {
    const { id } = await request.json();
    let list = (await env.CLIENTS.get("all", { type: "json" })) || [];
    list = list.filter((c) => c.id !== id);
    await env.CLIENTS.put("all", JSON.stringify(list));
    return json({ ok: true }, 200, cors);
  }

  return json({ error: "method_not_allowed" }, 405, cors);
}
