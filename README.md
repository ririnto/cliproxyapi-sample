# CLIProxyAPI Sample

로컬 프록시 하나로 Codex OAuth, GitHub Copilot, Z.ai의 GLM 모델, Mistral의 Chat Completions 모델을 사용할 수 있다.
Homebrew와 Docker Compose 중 하나를 선택하고 저장소 루트에서 시작한다.
두 설치 방식 모두 기본 접속 주소는 `http://127.0.0.1:8317`이다.

## Homebrew로 실행

CLIProxyAPI v8 이상을 설치한다.

```sh
brew install cliproxyapi
cp -i config.example.yaml "$(brew --prefix)/etc/cliproxyapi.conf"
```

Homebrew는 설치할 때 기본 설정 파일도 만든다.
기존에 사용하던 설정이 있다면 복사 확인에 `n`을 입력하고 필요한 항목을 병합한다.
GLM을 사용하려면 복사한 설정의 `__ZAI_API_KEY__`를 Z.ai 키로 교체한다.

> [!IMPORTANT]
>
> `server.host`는 `127.0.0.1`로 유지한다.

```sh
brew services start cliproxyapi
brew services info cliproxyapi
```

GPT를 사용하려면 같은 사용자로 로그인한다.

```sh
cliproxyapi --codex-device-login
```

`server.trusted-proxies`처럼 재시작이 필요한 값을 바꾸면 `brew services restart cliproxyapi`를 실행한다.
서비스를 종료할 때는 `brew services stop cliproxyapi`를 사용한다.

## Docker Compose로 실행

```sh
cp -i config.example.yaml config.yaml
```

기본 bridge 네트워크에서는 `config.yaml`의 `server.host`를 `"0.0.0.0"`으로 바꾼다.
[Compose 설정](compose.yaml)은 호스트의 `127.0.0.1:8317`만 컨테이너에 연결한다.
GLM을 사용하려면 이 파일에서 `__ZAI_API_KEY__`를 Z.ai 키로 교체한다.

```sh
docker compose up -d
docker compose ps
```

GPT를 사용하려면 컨테이너에서 로그인한다.
계정 파일은 호스트의 `./auths`에 남는다.

```sh
docker compose exec cli-proxy-api /CLIProxyAPI/CLIProxyAPI -no-browser --codex-device-login
```

Linux에서 host 네트워크를 선택하면 다음 설정을 적용한다.

- 서비스에 `network_mode: host`를 설정한다.
- `ports`를 제거한다.
- `server.host`를 `"127.0.0.1"`로 유지한다.

Docker Desktop에서는 host networking을 먼저 활성화해야 한다.

이미지나 마운트 경로를 바꾸려면 [Compose 설정](compose.yaml)의 `CLI_PROXY_*` 환경 변수를 사용한다.

## 모델 목록 확인

```sh
curl --fail --silent --show-error http://127.0.0.1:8317/v1/models
```

응답의 `data[].id`에서 프록시가 공개한 모델 ID를 확인한다.

GPT가 보이지 않으면 서비스를 실행한 환경에서 Codex 로그인을 마쳤는지 확인한다.
실제 모델 접근 권한은 해당 계정으로 추론 요청을 보냈을 때 확인할 수 있다.

[샘플](config.example.yaml)의 `access.api-keys`에 클라이언트 키를 추가했다면 `Authorization: Bearer <클라이언트 키>` 헤더를 보낸다.
공급자 키는 설치한 프록시 설정에만 둔다.
API 호환 모드를 일부 모델에만 다르게 적용하려면 [라우트](cliproxyapi/models.yaml)에서 해당 모델의 `is-compat`를 지정한다.

Codex OAuth에서 `gpt-6.3-astra`의 Persistent 모드는 [CLIProxyAPI v8.1.23](https://github.com/router-for-me/CLIProxyAPI/releases/tag/v8.1.23) 이상에서 모델 카탈로그를 통해 지원된다.
Codex API 키로 같은 모델을 직접 등록할 때는 [설정 예시](config.example.yaml)의 `api-keys.codex`처럼 모델의 `thinking` 아래에 `modes: [persistent]`를 추가한다.
프록시는 Z.AI의 [Anthropic Messages API](https://docs.z.ai/devpack/tool/claude)로 GLM 요청을 보낸다.
기존 설정에서는 `api-keys.claude`의 `zai` 그룹에서 각 키에 `native-tool-search: true`를 지정한다.
Codex가 `tool_search`를 요청하면 프록시가 검색 결과를 `defer_loading`과 `tool_reference`로 전달한다.
GLM 입력 형식은 [선택기 정책](.codex/models.yaml), 공급자별 지원 강도는 [모델 설정](cliproxyapi/models.yaml)에서 확인한다.
GLM-5.4와 GLM-5.3-Flash에서는 `medium`이 `high`로, `xhigh`가 `max`로 변환된다.

Codex OAuth 계정에 `"prefix": "openai"`를 지정하면 `openai/` 접두사로 해당 계정을 선택할 수 있다.
선택기에 표시된 모델이 프록시에도 공개됐는지는 `/v1/models`에서 확인한다.

### 모델 별칭의 경로를 오프라인으로 확인하기

저장소에서 `pnpm install --frozen-lockfile`로 의존성을 설치한 뒤 실행한다.
명령은 생성된 [샘플](config.example.yaml)만 읽고 JSON 한 줄을 출력한다.
실행 중인 프록시, 계정 권한이나 잔여 할당량은 확인하지 않는다.

```sh
pnpm --silent explain:route glm-5.4
```

`status`가 `resolved`이면 종료 코드는 0이다.
`routes`에는 공급자(`provider`), 원본 모델(`model`), 우선순위(`priority`)가 선택 순서대로 나온다.
예를 들어 `glm-5.4`는 Z.AI의 `glm-5.4`가 먼저이고 Mistral의 `zai-glm-5-4`가 대체 경로다.

`gpt-6.3-astra`는 Codex와 Copilot의 계정별 우선순위가 샘플에 없어 두 후보 모두 `priority: null`이다.
이처럼 순서가 불분명하거나 동률이면 `ambiguous`이므로 첫 후보를 자동으로 선택하지 않는다.
`ambiguous`, 비활성 경로만 있는 `disabled`, 등록되지 않은 `unknown`은 종료 코드 1을 반환한다.
인자가 잘못되거나 샘플을 읽거나 해석할 수 없으면 종료 코드는 2다.

예상과 다른 공급자가 나오면 [모델 설정](cliproxyapi/models.yaml)의 `routes` 또는 [프록시 재정의](cliproxyapi/config.overrides.yaml)의 `oauth.model-alias`와 `oauth.excluded-models`를 확인한다.
`pnpm generate:cliproxyapi`로 다시 생성한 뒤 같은 별칭을 조회한다.

### 429 응답을 받으면 같은 별칭의 다른 공급자로 전환하기

새 세션은 같은 별칭으로 사용할 수 있는 공급자 중 `priority`가 높은 곳부터 시도한다.
예를 들어 Z.AI에 고정된 세션에서 `glm-5.4` 요청이 출력 전 429로 실패할 수 있다.
프록시가 이 오류를 전환 대상으로 분류하고 Mistral을 사용할 수 있으면 `zai-glm-5-4`를 시도한다.
세션 고정이 켜져 있고 Mistral을 계속 사용할 수 있으면 다음 요청도 Mistral로 보낸다.

샘플 설정에서는 모든 후보가 429나 503처럼 재시도 가능한 오류를 반환하면 후보를 한 번 더 순회한다.
후보가 하나라면 최대 두 번 호출하고, 두 번 모두 실패하면 마지막 오류를 반환한다.
예상보다 호출이 많다면 공급자나 키에 별도 재시도 설정이 있는지 확인한다.

기존 설치에는 [프록시 샘플](config.example.yaml)의 `routing.retry`와 `upstream.codex`의 스트림 시작 설정을 병합한다.
이전에 `stream-bootstrap-timeout`을 `"15s"`로 지정했다면 기본값으로 되돌려 첫 토큰이 늦어져도 전환할 수 있게 한다.
버퍼가 48프레임이나 1 MiB에 도달하면 첫 토큰 전에도 전환 기회가 끝날 수 있다.
SSE는 빈 줄과 주석을 포함한 줄 단위로, WebSocket은 메시지 단위로 프레임을 센다.
첫 이벤트 전달이 늦어질 수 있으므로 역방향 프록시를 사용한다면 읽기 제한 시간을 확인한다.
이미 본문을 보냈다면 중복 출력을 막기 위해 요청을 다시 보내지 않는다.

### 할당량 소진 시 Copilot으로 전환

[생성된 샘플](config.example.yaml)에서 `oauth.model-alias.copilot`, `oauth.settings.copilot`, `oauth.excluded-models`, `requests.payload.override-raw`와 `requests.payload.filter`를 설치한 설정에 병합한다.
ChatGPT를 먼저 사용하려면 Codex OAuth 계정 JSON의 최상위에 `"priority": 1`을 추가하고 Copilot은 기본 우선순위로 둔다.
다른 공급자를 우선할 때도 해당 계정의 우선순위를 Copilot보다 높게 설정한다.

자동 전환을 사용하려면 계정 접두사 없이 모델 별칭을 요청한다.
Copilot만 해당 모델을 제공하면 첫 요청부터 Copilot을 사용한다.
전환되지 않으면 Copilot 계정의 모델 접근 권한과 계정별 `excluded_models`를 확인한다.
계정별 제외 목록이 공급자 설정보다 우선한다.

Copilot으로 보내는 Chat Completions 요청의 마지막 메시지가 `developer`이면 응답이 중복되거나 깨질 수 있다.
`requests.payload.override-raw`는 이때 빈 `user` 메시지를 하나 덧붙인다.
설정을 옮길 때 `match`는 각 `models` 항목 안에 둔다.
규칙 바로 아래에 두면 CLIProxyAPI가 조건을 무시하고 해당 모델의 모든 요청에 메시지를 추가한다.
마지막이 `user`나 `tool`인 요청과 다른 공급자의 요청은 바꾸지 않는다.
Copilot OAuth 경로는 `developer`를 `system`으로 바꾸므로 이 규칙은 `github_copilot` 호환 공급자에만 적용된다.

`fork`를 생략하면 별칭으로 연결한 Copilot 모델은 `/v1/models`에 별칭으로만 공개된다.
모델별 별칭과 컨텍스트 한도는 [Copilot 모델 설정](cliproxyapi/config.overrides.yaml)에서 확인한다.

### Claude OAuth 연결

[샘플의 `oauth.settings.claude`와 `oauth.excluded-models.claude`](config.example.yaml)를 설치한 프록시 설정에 병합한다.
Homebrew에서는 `cliproxyapi --claude-login`을 실행한다.
Docker Compose에서는 `docker compose exec cli-proxy-api /CLIProxyAPI/CLIProxyAPI -no-browser --claude-login`을 실행한다.
로그인 후 Claude OAuth를 우선하려면 계정 JSON에 최상위 `"priority": 1`을 추가한다.
이미 같은 모델을 제공하는 Claude API 키의 우선순위도 `1`이면 OAuth와 API 키가 같은 우선순위로 선택된다.
Claude OAuth와 Copilot에 같은 요청 ID를 사용하려면 [Copilot 별칭](cliproxyapi/config.overrides.yaml)을 확인한다.

### Mistral 연결

설치한 프록시 설정에서 `__MISTRAL_API_KEY__`를 Studio 키로 교체한다.
키가 없는 공급자의 항목은 설치한 설정의 `api-keys`에서 제거한다.
새 세션의 공급자 순서는 [별칭별 경로 조회](#모델-별칭의-경로를-오프라인으로-확인하기)로 확인한다.
기존 세션에는 프록시의 세션 고정 규칙이 적용된다.
프록시가 Mistral 요청에 `metadata.call_source: vibe_code`를 넣으므로 해당 사용량은 Vibe 예산으로 집계된다.

## Codex 모델 선택기 연결

사용자 설정을 덮어쓰지 않도록 [생성한 카탈로그](.codex/model_catalog.json)만 먼저 복사한다.

```sh
codex_dir="${CODEX_HOME:-$HOME/.codex}"
mkdir -p "$codex_dir"
cp -i .codex/model_catalog.json "$codex_dir/model_catalog.json"
```

[Codex 설정](.codex/config.toml)에서 모델, 카탈로그 경로, 공급자와 프록시 주소를 같은 디렉터리의 `config.toml`에 병합한다.
최상위 키는 첫 테이블 위에 한 번만 쓰고 `[model_providers.openai]`는 비워 둔다.
하위 에이전트와 메시지 처리 방식까지 적용하려면 `[agents]`와 `[features]`에서 필요한 항목만 선택한다.
새 세션에서 `/model`을 열어 사용할 모델이 보이는지 확인한다.

전체 파일을 적용하면 `approval_policy = "never"`와 `sandbox_mode = "danger-full-access"`도 적용된다.
Codex가 실행한 셸 명령은 사용자 권한으로 파일과 네트워크에 접근한다.
앱과 MCP 도구의 자동 승인 범위를 확인하고 [Lean 프로젝트를 고정](#lean-mcp-사용하기)한다.
[OpenCode V2 설정](opencode.json)은 모든 작업과 리소스에 `allow`를 지정한다.
두 클라이언트의 유효 권한은 프로젝트 신뢰 및 조직 정책의 영향도 받는다.

- [Codex 설정 참조](https://developers.openai.com/codex/config-reference/)
- [OpenCode 권한](https://opencode.ai/docs/permissions/)

## Lean MCP 사용하기

[플러그인을 설치](#lean과-tla-설치)한 뒤 승인한 Lake 프로젝트 루트에서 호스트를 시작한다.
루트에 `lake-manifest.json`과 `lakefile.toml` 또는 `lakefile.lean`이 있어야 한다.
Lake는 프로젝트 코드를 실행할 수 있고 [Codex 설정](.codex/config.toml)은 Lean 도구를 자동 승인한다.
다른 경로를 선택할 수 없도록 프로젝트를 고정한다.

```sh
unset LEAN_PLUGIN_ALLOW_PROJECT_SELECTION
LEAN_PLUGIN_PROJECT="$(pwd -P)" codex
```

경로를 생략하면 서버의 작업 디렉터리가 프로젝트가 되며, 스레드 밖에서는 `CODEX_HOME`일 수 있다.
호출마다 프로젝트를 바꿔야 한다면 먼저 Lean 승인 모드를 `prompt`로 바꾸고 사용자가 경로와 도구를 확인할 수 있을 때만 선택을 허용한다.
Claude Code는 시작한 프로젝트에 고정되므로 다른 프로젝트에서는 새 세션을 연다.

`lean_diagnostics`의 `file`에는 프로젝트 기준 상대 경로를 쓴다.
공식 Lean 가이드는 별도 설치 없이 MCP의 `resources/list`로 찾고 `resources/read`로 읽는다.
첫 실행에서 npm이 [Lean 런타임](https://github.com/ririnto/lean-plugin#choose-the-runtime)을 설치하므로 `LEAN_SYSROOT`는 해제해 둔다.
같은 버전의 기존 nightly를 쓸 때만 `bin/lean`과 `bin/lake`가 있는 배포본 루트의 절대 경로를 지정한다.
빈 값이나 잘못된 경로를 지정하면 npm 런타임으로 재시도하지 않는다.
Claude Code에서 시작 시간이 부족하면 `MCP_TIMEOUT=60000 claude`로 실행한다.
이 제한은 해당 세션의 모든 MCP 서버에 적용된다.

Linux에서는 `/usr/bin/bwrap`에 Bubblewrap이 필요하다.
macOS에서 `lean_verify`는 Lake의 Seatbelt 샌드박스를 사용하며 의존성을 해석할 때 네트워크에 접근할 수 있다.

## Freehand 설정 설치

[Freehand 설정](.freehand/config.json)은 로컬 프록시 `127.0.0.1:8317`에 연결한다.
사용할 모델이 프록시의 `/v1/models`에 있는지 확인한다.
기존 설정이나 로그인 정보가 있으면 파일을 덮어쓰지 말고 필요한 항목만 병합한다.
MCP 서버만 추가할 때는 `config.json`의 `mcp_servers` 항목만 병합한다.
[인증 템플릿](.freehand/auth.json)의 `sk-dummy`는 예시 값이다.
[모델 단가](.freehand/models.json)는 Freehand의 사용 비용 표시에 쓰인다.

```sh
freehand_dir="${FREEHAND_HOME:-$HOME/.freehand}"
mkdir -p "$freehand_dir"
cp -i .freehand/config.json .freehand/models.json .freehand/auth.json "$freehand_dir/"
cp -i AGENTS.template.md "$freehand_dir/AGENTS.md"
freehand mcp list
```

로컬 서버에는 Bun과 `npx`가 필요하며 `ddgs`가 없으면 `uvx`를 사용한다.
Context7을 사용하려면 Freehand를 실행하는 환경에 `CONTEXT7_API_KEY`를 설정한다.
`freehand mcp tools <서버명>`으로 각 서버의 연결을 확인한다.

### Herdr에서 Freehand 상태 표시

[어댑터](.local/bin/freehand-herdr)를 설치한 뒤 [셸 설정](.zshrc)의 `local Freehand / Herdr` 블록을 기존 `~/.zshrc`에 한 번만 병합한다.
Herdr 셸의 `PATH`에서 처음 찾는 `python3`은 `python3 -I -c "import freehand"`를 실행할 수 있어야 한다.
Freehand를 별도 가상환경에 설치했다면 해당 환경의 `bin` 디렉터리를 `PATH` 앞에 둔다.

```sh
mkdir -p "$HOME/.local/bin"
install -m 755 .local/bin/freehand-herdr "$HOME/.local/bin/freehand-herdr"
```

새 Herdr 대화형 셸에서 `alias freehand`로 적용 여부를 확인한다.
어댑터는 Freehand 0.1.4와 0.1.5가 Herdr 터미널의 포그라운드에서 실행될 때 작업, 입력 대기, 유휴 상태를 표시한다.
Herdr가 `freehand` 에이전트 유형을 지원하면 상태를 판별할 수 없는 구간에 미확인 상태도 표시한다.
다른 Freehand 버전은 상태 보고 없이 실행한다.

## 사용자 지침과 Cursor 규칙 설치

Claude Code, Codex, [Freehand](#freehand-설정-설치)는 [사용자 지침](AGENTS.template.md)을 공유한다.
대상에 로컬 지침이나 심볼릭 링크가 있다면 복사 전에 내용을 확인하고 보존할 항목을 병합한다.

```sh
claude_dir="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
codex_dir="${CODEX_HOME:-$HOME/.codex}"
mkdir -p "$claude_dir" "$codex_dir" "$HOME/.cursor/rules"
cp -i AGENTS.template.md "$claude_dir/CLAUDE.md"
cp -i AGENTS.template.md "$codex_dir/AGENTS.md"
cp -i .cursor/rules/pstack-models.mdc "$HOME/.cursor/rules/pstack-models.mdc"
```

새 세션을 시작하면 각 클라이언트가 사용자 지침을 읽는다.
Codex 사용자 디렉터리에 비어 있지 않은 `AGENTS.override.md`가 있으면 그 파일이 우선한다.

## Claude Code 자동 압축 설정

[Claude Code 설정](.claude/settings.json)에서 `env.CLAUDE_CODE_MAX_CONTEXT_TOKENS`, `autoCompactWindow`, `modelSettings`의 모델별 `autoCompactWindow`를 사용자 설정에 병합한다.
컨텍스트 상한과 자동 압축 기준은 별개다.
`haiku` 별칭은 `gpt-6-luna`를 가리키므로 Claude Haiku의 기준을 바꾸려면 `claude-haiku-5-5` 항목을 수정한다.

## 호스트별 플러그인

[Claude Code 설정](.claude/settings.json)은 `codex-app-server@sinon`을 활성화한다.
Codex용 `sinon` 마켓플레이스와 [Codex 설정](.codex/config.toml)에는 이 플러그인이 없다.
이전에 Codex에 설치했다면 `codex plugin list --json`에서 설치 ID를 확인하고 `codex plugin remove codex-app-server@sinon`으로 해당 사본만 제거한다.

### Lean과 TLA+ 설치

Node.js 24.6.0 이상과 `npx`를 준비하고 사용하는 호스트의 명령만 실행한다.
`sinon`을 이미 등록했다면 첫 줄 대신 [마켓플레이스를 갱신](https://github.com/ririnto/sinon#update-installed-plugins)하고 기존 Git 버전의 [TLA+](https://github.com/ririnto/tlaplus-plugin)도 업데이트한다.

Codex에서 기존 Lean 직접 등록을 쓰던 경우 `[mcp_servers.lean]`과 그 하위 설정을 제거한다.
[Codex 설정](.codex/config.toml)처럼 개인 사본은 비활성으로 두고 [Lean 프로젝트를 고정](#lean-mcp-사용하기)한 뒤 도구를 사용한다.

```sh
codex plugin marketplace add https://github.com/ririnto/sinon.git --ref main
codex plugin add lean@sinon
codex plugin add tlaplus@sinon
codex mcp list --json
```

Codex 목록에 `lean`과 `tlaplus`가 각각 한 번만 나타나는지 확인한다.
Claude Code에서는 두 플러그인이 모두 활성 상태인지 확인한다.

```sh
claude plugin marketplace add https://github.com/ririnto/sinon.git#main
claude plugin install lean@sinon
claude plugin install tlaplus@sinon
claude plugin list --json
```

### Workgraph 설치

두 호스트에서 [Workgraph](https://github.com/ririnto/workgraph)를 사용하려면 `sinon` 마켓플레이스에서 `workgraph@sinon`을 설치한다.
시작 훅을 사용하던 버전은 업데이트하고 새 세션을 연다.
Codex는 `codex plugin list --json`, Claude Code는 `claude plugin details workgraph`와 `/hooks`로 설치본을 확인한다.
세션이나 하위 에이전트가 시작될 때 지침을 삽입하는 훅이 없어야 한다.
작업을 조율할 때 Codex에서는 `$workgraph:main-agent-contract`, Claude Code에서는 `/workgraph:main-agent-contract`를 선택한다.
개발 지침만 필요하면 각각 `$workgraph:development`와 `/workgraph:development`를 선택한다.

## Claude Code 상태줄 설치

```sh
dest="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
mkdir -p "$dest/statusline"
cp -i .claude/statusline.ts "$dest/"
cp -i .claude/statusline/*.ts .claude/statusline/providers.json "$dest/statusline/"
```

[Claude Code 설정](.claude/settings.json)의 `statusLine`만 사용자 설정에 병합한다.
다른 저장소에서도 하위 에이전트의 컨텍스트 막대와 경과 시간을 보려면 `subagent-row`를 복사한다.
사용자 사본이 이 저장소의 사본보다 우선하므로 기존 설치를 먼저 확인한다.

```sh
dest="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
mkdir -p "$dest/skills"
cp -Ri .claude/skills/subagent-row "$dest/skills/"
```

Claude Code를 재시작한다.

사용량이 늦게 표시되면 [캐시 동작](#상태줄-사용량이-늦게-표시될-때)을 확인한다.

## Codex CLI 상태줄 설치

```sh
codex_dir="${CODEX_HOME:-$HOME/.codex}"
mkdir -p "$codex_dir/statusline"
cp -i .codex/statusline.ts "$codex_dir/statusline.ts"
cp -i .codex/statusline/*.ts .codex/statusline/providers.json "$codex_dir/statusline/"
```

저장소의 `.codex/statusline`은 `.claude/statusline`을 가리키는 심볼릭 링크다.
설치 명령은 공급자 파일을 Codex 설정 디렉터리에 복사하므로 Claude Code를 설치하지 않아도 된다.

[Codex 설정](.codex/config.toml)의 `features.tui_extensions_statusline`을 사용자 설정에 병합한다.
상태줄 서버를 쓰려면 사용자 `config.toml`에 아래 내용을 추가한다.
기존 테이블이 있으면 필요한 키만 병합한다.

```toml
[mcp_servers.statusline]
command = "sh"
args = ["-c", 'exec node "${CODEX_HOME:-$HOME/.codex}/statusline.ts"']
env_vars = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "MINIMAX_API_KEY", "MISTRAL_API_KEY", "ZHIPU_API_KEY"]

[mcp_servers.statusline.env]
NODE_USE_SYSTEM_CA = "1"

[tui.status_line_provider]
server = "statusline"
tool = "statusline"
```

Copilot 사용량을 표시하려면 호스트에 이미 설정한 `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN` 중 하나의 이름만 `env_vars`에 추가한다.
변수 값은 설정 파일에 쓰지 않는다.
Codex CLI를 재시작한다.

### 상태줄 사용량이 늦게 표시될 때

두 클라이언트는 `~/.cache/statusline/usage.sqlite`를 공유한다.
800ms 안에 응답을 받지 못하면 마지막 사용량이나 기본 상태줄을 표시하고 백그라운드에서 갱신한다.
30분 넘게 지난 값에는 UTC 조회 시각이 표시된다.
서버가 `Retry-After`를 보내거나 다른 세션이 이미 갱신 중이면 다음 조회가 늦어질 수 있다.
다음 갱신 후 UTC 시각이 바뀌거나 사라지는지 확인한다.
잠금이 길어지면 갱신 프로세스는 최대 2분 동안 기다린다.
저널이나 WAL을 지우면 커밋 여부를 판별하지 못할 수 있다.
업데이트 뒤에도 문제가 남으면 두 호스트의 진입 파일과 [공유 모듈](.claude/statusline)을 함께 다시 복사한다.
재시도 간격은 [캐시 테스트](tests/statusline-cache.test.ts), 잠긴 데이터베이스의 복구 조건은 [복구 구현](.claude/statusline/rollback-recovery.ts)에서 확인한다.

## 개발 검증

| 바꿀 항목 | 수정할 파일 | 다시 생성 |
| --- | --- | --- |
| Codex에서 표시하는 모델과 컨텍스트 상한 | [Codex 선택기 정책](.codex/models.yaml) | `pnpm generate:model-catalog` |
| 프록시 라우트, 모델, 컨텍스트 기본값 | [모델 설정](cliproxyapi/models.yaml) | `pnpm generate:cliproxyapi` |
| 프록시 공통 설정, Codex 모델 제외, 요청 필터 | [프록시 재정의](cliproxyapi/config.overrides.yaml) | `pnpm generate:cliproxyapi` |
| Codex 에이전트 TOML | [pstack 에이전트 원본](https://github.com/cursor/plugins/tree/main/pstack/agents) | `pnpm generate:agents` |

`pnpm generate`는 위 생성기를 모두 실행한다.
선택기와 프록시는 [버전 비교 코드](.codex/model-versions.ts)를 공유하지만 각 디렉터리의 `models.yaml`을 따로 읽는다.
선택기는 제외 목록을 적용한 뒤 모델 계열별로 최신 버전을 정한다.
프록시는 Codex OAuth 설정에 `visibility: list`인 최신 버전과 직접 지정한 모델을 포함한다.
프록시 생성기는 [CLIProxyAPI의 main 샘플](https://github.com/router-for-me/CLIProxyAPI/blob/main/config.example.yaml)에 로컬 설정을 적용한다.
`pnpm check:cliproxyapi`와 `pnpm check:model-catalog`는 임시 디렉터리에서 생성한 결과를 저장소 파일과 비교한다.
차이가 있으면 파일을 덮어쓰지 않고 종료 코드 1을 반환한다.

Copilot 요청 재정의를 바꿨다면 `cliproxyapi`를 설치한 뒤 `node --test tests/copilot-trailing-developer.test.ts`를 실행한다.
이 검사는 격리한 프록시와 모의 상위 서버로 마지막 `developer` 메시지 처리를 확인하며, `cliproxyapi`가 없으면 건너뛴다.

### Codex 선택기 정책

[로컬 YAML 정책](.codex/models.yaml)의 `models`에서 모델별 설정을 편집한다.
중복 키, 복합 키, YAML 별칭과 사용자 정의 태그는 사용할 수 없다.
`pnpm generate:model-catalog`는 [공식 models.json](https://raw.githubusercontent.com/openai/codex/refs/heads/main/codex-rs/models-manager/models.json)을 읽어 [.codex/model_catalog.json](.codex/model_catalog.json)을 만든다.
Codex는 생성된 파일을 읽는다.
생성기는 설치된 사용자 설정을 변경하지 않는다.

공식 원본을 `models.json`으로 저장해 두면 의존성 설치 후 네트워크 없이 생성하고 검사할 수 있다.
생성 결과를 다시 원본으로 쓰면 이미 제외한 모델을 찾을 수 없다.

```sh
pnpm generate:model-catalog ./models.json
pnpm check:model-catalog ./models.json
pnpm generate:model-catalog - --check < ./models.json
node --test tests/model-catalog.test.ts
```

선택기에서만 추론 강도를 숨기려면 [Luna 예시](.codex/models.yaml)처럼 기존 모델에 `exclude-effort`를 지정한다.
프록시 요청에는 영향을 주지 않는다.

`supported_reasoning_levels`에는 추론 강도 이름이나 `effort`와 `description`을 가진 객체를 순서대로 적는다.
`exclude-effort`는 모델별 재정의 후 적용하며 결과 파일에는 남지 않는다.
지원하지 않는 강도, 중복된 값, 빈 목록이나 모든 강도를 제외하는 설정은 거부한다.
기본 강도를 제외하려면 같은 항목의 `default_reasoning_level`에 남은 강도 하나를 지정한다.
잘못된 입력이나 검사 실패는 기존 선택기 파일을 덮어쓰지 않는다.

- `slug`는 입력마다 고유해야 하며, 재정의할 때 배열은 통째로 교체된다.
- `excluded-models`는 재정의보다 우선한다.
- 숨겨진 이전 GPT 모델이나 업그레이드 대상 모델을 표시하려면 `visibility: list`를 지정한다.
- 새 모델은 첫 공식 모델의 속성을 상속하므로 입력 형식과 도구 제한을 확인한다.
- 모델별 `context_window`와 `prefer_websockets`는 공통 기본값보다 우선한다.

### 프록시 모델 설정

- Codex OAuth 모델별 컨텍스트 한도는 `cliproxyapi/models.yaml`의 `oauth.codex.model-settings`에서 모델 이름과 `max-context-length`로 설정한다.
- 프록시에서 제외할 Codex 모델의 정확한 ID는 `cliproxyapi/config.overrides.yaml`의 `oauth.excluded-models.codex`에 적는다.
- 프록시 라우트는 모델별 `max-context-length`를 사용하고, 생략하면 프록시의 `defaults.max-context-length`를 사용한다.
- 같은 별칭의 요청 값이 다르면 프록시 생성기는 가장 작은 값을 사용하고 경고를 출력한다.
- 공식 카탈로그에 같은 별칭이 있으면 프록시는 원본 모델의 최대값도 적용한다.
- `efforts`는 지원하는 값을 낮은 값부터 적는다.
- 프록시 YAML에서 반복되는 `efforts` 목록은 `<<: &이름`으로 정의하고 `<<: *이름`으로 재사용한다.
- 공급자 라우트 키에는 샘플 값만 두고 실제 키는 설치한 설정에 넣는다.

### 프록시 재정의

생성기가 업스트림 블록을 찾지 못하면 [재정의 파일](cliproxyapi/config.overrides.yaml)의 `anchor`와 원본을 비교한다.
기존 내용을 주석으로 남겨야 하는 블록에만 `comment: true`를 쓴다.

### Codex 에이전트 설치

`pnpm generate:agents`로 `.codex/agents/`의 `poteto-agent.toml`과 `comment-sicko.toml`을 갱신한다.
사용할 파일을 `${CODEX_HOME:-$HOME/.codex}/agents/`에 복사한다.

### 로컬 검사와 CI

기여 시 [공통 개발 지침](.agents/engineering.md)을 참고한다.
[package.json](package.json)에 지정된 Node.js와 pnpm을 사용한다.
`git-sync` 테스트에는 uv, Python 3.11 이상, Git, `fd` 또는 `fdfind`가 필요하다.
`poe check:test`는 임시 Git 저장소에서 [git-sync](.local/bin/git-sync)를 실행한다.
[update-plugins](.local/bin/update-plugins)는 임시 홈에서 모의 Claude와 Codex CLI로 검사한다.

```sh
pnpm install --frozen-lockfile
uv run --locked poe check:test
pnpm pre-push
```

[CI](.github/workflows/checks.yml)는 `pnpm install --frozen-lockfile`과 `pnpm check`만 실행한다.
`pnpm pre-push`는 `pnpm test`로 Node 테스트를 실행한 뒤 `pnpm check`를 실행한다.
두 Python 도구의 테스트는 별도로 실행한다.

다른 저장소에서 재사용하려면 [Codex 카탈로그 생성기 복사](docs/copy-model-catalog.md)와 [Markdown 규칙 복사](docs/copy-markdown-rules.md)를 참고한다.
