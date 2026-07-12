# 선우컴퓨터 전자세금계산서 앱

볼타(bolta.io) API로 발행/수정발행/대량발행/거래처관리를 하는 앱입니다.
프론트엔드(GitHub Pages, 정적 파일)와 백엔드(Cloudflare Worker, API 키 보관)로 나뉘어 있습니다.
**정적 페이지에 API 키를 직접 넣으면 누구나 코드보기로 키를 훔쳐볼 수 있어서, 반드시 이 구조를 유지하세요.**

## 1. 볼타 쪽 사전 준비

1. 이미 `SupplierKey_...` 를 발급받으셨다면 그대로 사용합니다. (`POST /v1/suppliers` 로 등록 시 발급되는 값)
2. **공동인증서 등록이 아직 안 되어 있다면 1회만** 볼타의 "공급자 공동인증서 등록 URL 조회" API로 URL을 받아 선우컴퓨터 명의로 등록해야 합니다. 이 등록은 최초 1회만 하면 되고, 이후에는 API 호출만으로 발행되며 매번 인증서 로그인을 하지 않습니다. (Worker에는 이 과정을 자동화하는 코드는 넣지 않았습니다 - 1회성이라 대시보드에서 직접 하시는 걸 권장합니다.)
3. 처음엔 반드시 `test_` 로 시작하는 테스트 키로 전체 플로우(발행/대량발행/수정발행)를 검증한 뒤, 문제없으면 `live_` 키로 바꾸세요.

## 2. Cloudflare Worker 배포 (API 키를 숨기는 서버)

```bash
npm install -g wrangler
cd worker
wrangler login

# 거래처 저장용 KV 생성 (출력되는 id를 wrangler.toml의 id 값에 붙여넣기)
wrangler kv namespace create CLIENTS

# 비밀값 등록 (하나씩 실행, 값 입력 프롬프트가 뜹니다)
wrangler secret put BOLTA_API_KEY            # test_xxx 또는 live_xxx
wrangler secret put BOLTA_SUPPLIER_KEY       # SupplierKey_xxx
wrangler secret put ANTHROPIC_API_KEY        # console.anthropic.com 에서 발급 (사진 자동입력용)
wrangler secret put APP_TOKEN                # 아무 임의 문자열 (앱<->워커 암호, 예: 32자 랜덤 문자열)
wrangler secret put SUPPLIER_MANAGER_EMAIL   # 세금계산서에 표기될 공급자 담당자 이메일
wrangler secret put ALLOWED_ORIGIN           # 예: https://아이디.github.io  (선택, 안 넣으면 전체 허용)

wrangler deploy
```

배포가 끝나면 `https://sunwoo-tax-invoice.<계정>.workers.dev` 같은 주소가 출력됩니다. 이 주소를 기억해두세요.

## 3. GitHub Pages에 프론트엔드 올리기

`public/index.html` 파일 하나만 있으면 됩니다. 기존 영수증/견적서 앱과 같은 저장소에 올리거나 새 저장소를 만들어도 됩니다.

## 4. 앱에서 최초 설정

1. 앱 접속 → **설정** 탭
2. Worker 주소에 2번에서 나온 workers.dev 주소 입력
3. APP_TOKEN에 2번에서 등록한 것과 **동일한 값** 입력 → 저장 (이 값은 이 기기의 브라우저에만 저장되고 GitHub에는 올라가지 않습니다)
4. **지문 등록** 버튼으로 이 기기의 생체인증을 등록

## 5. 참고 사항

- **거래처관리**는 Cloudflare KV에 저장되어 여러 기기(폰/PC)에서 같은 목록을 공유합니다.
- **공급자 정보는 코드에 고정**되어 있어(Worker의 `fixedSupplier`) 화면에서 바꿀 수 없습니다. 두 번째 사업장(일산 매장 등)을 별도로 발행해야 한다면 알려주시면 사업장 선택 기능을 추가하겠습니다.
- **비고란**은 "농협 217046-56-036735 박상현"이 기본값이며, 발행 화면에서 필요 시 수정 가능합니다.
- **수정발행(공급가액 변동)** 은 볼타 문서상 스펙이 명확히 확인되지 않은 부분이 있어 `베타`로 표시해두었습니다. 테스트 키로 먼저 검증해주세요. 문제가 있으면 알려주시면 같이 고치겠습니다.
- **지문/생체 인증**은 이 앱 자체의 "발행 버튼 잠금"입니다. 볼타 쪽 공동인증서 인증은 최초 1회 등록 후에는 API 호출만으로 재인증 없이 발행되므로, 매 발행 시 인증서 로그인은 원래도 없습니다.
- 사진 자동입력(OCR)은 브라우저 안에서 직접 동작하는 Tesseract.js를 사용합니다. 서버 호출도, API 키도, 결제도 필요 없습니다. 대신 정확도는 낮을 수 있어 자동입력 후 항목을 꼭 확인해주세요. (Worker의 `/api/ocr`, `ANTHROPIC_API_KEY`는 더 이상 프론트엔드에서 쓰지 않지만, 나중에 정확도를 높이고 싶으면 다시 연결할 수 있도록 코드는 남겨뒀습니다.)
