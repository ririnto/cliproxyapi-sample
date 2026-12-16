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

| Compose 환경 변수 | 기본값 |
| --- | --- |
| `CLI_PROXY_IMAGE` | `eceasy/cli-proxy-api` |
| `CLI_PROXY_CONFIG_PATH` | `./config.yaml` |
| `CLI_PROXY_AUTH_PATH` | `./auths` |
| `CLI_PROXY_LOG_PATH` | `./logs` |
| `CLI_PROXY_PLUGIN_PATH` | `./plugins` |

## 모델 목록 확인

```sh
curl --fail --silent --show-error http://127.0.0.1:8317/v1/models
```

응답의 `data[].id`에서 프록시가 공개한 모델 ID를 확인한다.

GPT가 보이지 않으면 서비스를 실행한 환경에서 Codex 로그인을 마쳤는지 확인한다.
실제 모델 접근 권한은 해당 계정으로 추론 요청을 보냈을 때 확인할 수 있다.

샘플의 `access.api-keys` 목록은 비어 있다.
여기에 클라이언트 키를 추가했다면 요청에 `Authorization: Bearer <클라이언트 키>` 헤더를 보낸다.
프록시는 모델 ID에 해당하는 공급자의 키를 사용한다.
[`cliproxyapi/models.yaml`](cliproxyapi/models.yaml)의 `defaults.is-compat: true`는 모든 API 키 모델에 적용된다.
개별 모델의 `routes.<프로토콜>.<공급자>.models[]`에 `is-compat`를 지정하면 해당 모델에만 그 값을 사용한다.

Codex와 프록시의 기본 컨텍스트 한도는 272,000토큰이다.
Codex OAuth의 `gpt-6.3-astra`는 272,000토큰으로 설정한다.
Codex OAuth에서 `gpt-6.3-astra`의 Persistent 모드는 [CLIProxyAPI v8.1.23](https://github.com/router-for-me/CLIProxyAPI/releases/tag/v8.1.23) 이상에서 모델 카탈로그를 통해 지원된다.
Codex API 키로 같은 모델을 직접 등록할 때는 [설정 예시](config.example.yaml)의 `api-keys.codex`처럼 모델의 `thinking` 아래에 `modes: [persistent]`를 추가한다.
프록시는 Z.AI의 [Anthropic Messages API](https://docs.z.ai/devpack/tool/claude)로 GLM 요청을 보낸다.
기존 설정에서는 `api-keys.claude`의 `zai` 그룹에서 각 키에 `native-tool-search: true`를 지정한다.
Codex가 `tool_search`를 요청하면 프록시가 검색 결과를 `defer_loading`과 `tool_reference`로 전달한다.
Codex 카탈로그는 GLM-5.4와 GLM-5.3-Flash의 입력을 텍스트와 이미지로 제한한다.
GLM-5.4 경로는 함수 호출과 스트리밍을 지원한다.
GLM-5.4와 GLM-5.3-Flash의 `low`, `high`, `max` 요청은 그대로 전달한다.
`medium`은 `high`로, `xhigh`는 `max`로 변환한다.

| 요청 | 프록시 동작 |
| --- | --- |
| GPT 모델 ID | Codex OAuth에서 `gpt-6.3-astra`, `gpt-6-sol`, `gpt-6-luna`를 사용한다. |
| `openai/` 접두사 | Codex OAuth 계정 파일에 `"prefix": "openai"`를 지정하면 접두사로도 요청할 수 있다. |

Codex 클라이언트 카탈로그에는 `gpt-daybreak-blue-latest`도 표시된다. 프록시 공개 여부는 CLIProxyAPI의 Codex OAuth 모델 카탈로그에 따른다.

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

예상과 다른 공급자가 나오면 [모델 설정](cliproxyapi/models.yaml)의 `routes` 또는
[프록시 재정의](cliproxyapi/config.overrides.yaml)의 `oauth.model-alias`와 `oauth.excluded-models`를 수정한다.
`pnpm generate:cliproxyapi`로 다시 생성한 뒤 같은 별칭을 조회한다.

### 429 응답을 받으면 같은 별칭의 다른 공급자로 전환하기

기존 설정을 사용한다면 [샘플](config.example.yaml)의 `routing.retry`와 `upstream.codex`에서 다음 값을 병합한다.

- `routing.retry.max-retry-credentials: 0`은 같은 별칭으로 요청할 수 있는 모든 후보를 허용한다.
- `upstream.codex.stream-bootstrap-buffering: true`는 Codex가 스트림 시작 직후 보낸 속도 제한 오류도 출력 전에 처리할 수 있게 한다.
- `upstream.codex.stream-bootstrap-timeout: "15s"`는 시작 이벤트를 보류할 시간을 다음 프레임이 도착할 때 확인한다.

예를 들어 Z.AI가 `glm-5.4` 요청에 HTTP 429를 반환하면 프록시는 Mistral의 `zai-glm-5-4`를 시도한다.
이미 Z.AI에 고정된 세션도 기본값인 `routing.session-affinity-rebind-on: "any"`에서 전환할 수 있다.
응답 본문을 출력한 뒤에는 요청을 다시 보내지 않는다.

모든 후보가 429를 반환하면 기본값인 `routing.retry.request-retry: 3`에 따라 최대 세 번 더 순회한다.
공급자나 키별 재시도 설정이 우선한다.
`routing.cooldown.disable-cooling: true`는 후속 요청에서 실패한 후보를 일시적으로 제외하지 않도록 한다.

### 할당량 소진 시 Copilot으로 전환

설치한 프록시 설정에 [샘플의 `oauth.model-alias.copilot`, `oauth.settings.copilot`, `oauth.excluded-models`, `requests.payload.filter`](config.example.yaml)를 병합한다.
ChatGPT를 먼저 사용하려면 Codex OAuth 계정 JSON에 최상위 `"priority": 1`을 추가한다.
Copilot 계정은 기본 우선순위인 `0`을 사용한다.
Claude, Gemini, MAI도 기존 자격 증명을 우선하려면 해당 자격 증명의 우선순위를 `1`로 지정한다.
자동 전환을 사용하려면 요청 모델 ID 앞에 계정 접두사를 붙이지 않는다.

| 요청 모델 ID | Copilot 대체 모델 |
| --- | --- |
| `gpt-6.2-sol` | `copilot/gpt-6.2-sol` |
| `gpt-6.3-astra` | `copilot/gpt-6.3-astra` |
| `gpt-6.1-terra` | `copilot/gpt-6.1-terra` |
| `gpt-6-luna` | `copilot/gpt-6-luna` |
| `claude-fable-5-2` | `copilot/claude-fable-5.2` |
| `claude-haiku-5-5` | `copilot/claude-haiku-5.5` |
| `claude-opus-5-5` | `copilot/claude-opus-5.5` |
| `claude-sonnet-5-5` | `copilot/claude-sonnet-5.5` |
| `gemini-4-hydrogen` | `copilot/gemini-4-hydrogen` |
| `gemini-4-neon` | `copilot/gemini-4-neon` |
| `mai-code-2` | `copilot/mai-code-2` |
| `mai-code-2-flash` | `copilot/mai-code-2-flash` |

새 세션에서는 요청 모델 ID를 제공하는 자격 증명 중 우선순위가 높은 것을 먼저 선택한다.
프록시가 출력 전 할당량 오류로 우선 자격 증명을 사용할 수 없다고 판단하면 같은 모델 ID를 제공하는 Copilot으로 재시도할 수 있다.
Copilot만 요청 모델 ID를 제공하면 처음부터 Copilot을 사용한다.
이미 응답을 전송한 요청은 오류를 받은 뒤 다음 요청에서 전환될 수 있다.
Copilot으로 전환된 세션에는 세션 고정이 적용되고, 새 세션에서는 할당량이 회복된 자격 증명이 다시 우선한다.

`fork`를 생략하면 별칭으로 연결한 Copilot 모델은 `/v1/models`에 별칭으로만 공개된다.
카탈로그 새로 고침은 모델 메타데이터를 갱신하며, 각 대체 경로는 연결한 Copilot 계정에 해당 모델 접근 권한이 있을 때 등록된다.
샘플은 현재 Copilot 카탈로그에서 계열별 이전 버전을 제외한다.
Gemini는 `gemini-4-hydrogen`과 `gemini-4-neon`, MAI Code는 `mai-code-2`와 `mai-code-2-flash`를 사용한다.
Copilot의 Fable, Opus, Sonnet, Gemini, MAI Code는 372,000토큰, Haiku는 128,000토큰을 공개한다.
Copilot 계정 JSON에 별도의 `excluded_models` 목록이 있으면 그 목록이 샘플의 공급자 설정보다 우선한다.

### Claude OAuth 연결

[샘플의 `oauth.settings.claude`와 `oauth.excluded-models.claude`](config.example.yaml)를 설치한 프록시 설정에 병합한다.
Homebrew에서는 `cliproxyapi --claude-login`을 실행한다.
Docker Compose에서는 `docker compose exec cli-proxy-api /CLIProxyAPI/CLIProxyAPI -no-browser --claude-login`을 실행한다.
로그인 후 Claude OAuth를 우선하려면 계정 JSON에 최상위 `"priority": 1`을 추가한다.
이미 같은 모델을 제공하는 Claude API 키의 우선순위도 `1`이면 OAuth와 API 키가 같은 우선순위로 선택된다.
최신 Fable, Opus, Sonnet은 372,000토큰, Haiku는 128,000토큰으로 공개된다.
Claude OAuth와 Copilot은 위 표의 요청 모델 ID를 공유한다.

### Mistral 연결

설치한 프록시 설정에서 `__MISTRAL_API_KEY__`를 Studio 키로 교체한다.
키가 없는 공급자의 항목은 설치한 설정의 `api-keys`에서 제거한다.
프록시는 Mistral 요청을 `https://api.mistral.ai/v1/chat/completions`로 보낸다.

| 모델 ID | 새 세션의 연결 우선순위 |
| --- | --- |
| `glm-5.4`, `glm-5.3-flash` | Z.AI, Mistral |
| `deepseek-v4.1-flash`, `mistral-large-4-0` | Mistral |

기존 세션에는 프록시의 세션 고정 규칙이 적용된다.
프록시가 Mistral 요청에 `metadata.call_source: vibe_code`를 넣으므로 해당 사용량은 Vibe 예산으로 집계된다.

## Codex 모델 선택기 연결

[Codex 설정](.codex/config.toml)은 로컬 프록시를 사용하며 기본 모델은 `gpt-6.3-astra`다.
기본 추론 강도는 `medium`이고 계획 모드에서는 `xhigh`를 사용한다.
하위 에이전트의 기본 모델은 `gpt-6.1-terra`이고 추론 강도는 `medium`이다.
동시에 열 수 있는 하위 에이전트는 주 에이전트를 제외하고 최대 12개다.
응답 도중 추가 지시를 보내도 진행 중인 응답을 즉시 중단하지 않도록 `instant_interrupt`를 `false`로 설정한다.
`defer_mailbox_preemption = true`로 설정하면 다른 에이전트의 메시지가 도착해도 추론, 진행 상황 안내 또는 부분 답변이 끝나는 시점에 현재 응답을 중단하지 않는다.
대기 중인 에이전트 메시지는 다음 모델 요청에 포함된다.
사용자 설정으로 적용하려면 먼저 카탈로그를 복사한다.

```sh
codex_dir="${CODEX_HOME:-$HOME/.codex}"
mkdir -p "$codex_dir"
cp -i .codex/model_catalog.json "$codex_dir/model_catalog.json"
```

같은 디렉터리의 `config.toml`에 아래 항목을 병합한다.
최상위 설정은 첫 번째 테이블 위에 둔다.
이미 있는 키나 테이블은 한 번만 선언한다.

```toml
model = "gpt-6.3-astra"
model_catalog_json = "model_catalog.json"
model_provider = "openai"
model_reasoning_effort = "medium"
openai_base_url = "http://localhost:8317/v1"
plan_mode_reasoning_effort = "xhigh"

[agents]
default_subagent_model = "gpt-6.1-terra"
default_subagent_reasoning_effort = "medium"
max_concurrent_threads_per_session = 12

[features]
defer_mailbox_preemption = true
instant_interrupt = false

[model_providers.openai]

[shell_environment_policy.set]
NODE_USE_SYSTEM_CA = "1"
```

`model_providers.openai` 테이블은 비워 둔다.
`shell_environment_policy.set`의 `NODE_USE_SYSTEM_CA`는 Codex가 실행한 셸 명령에서 Node.js가 시스템 CA 인증서를 사용하도록 설정한다.
새 Codex 세션에서 `/model`을 열어 `gpt-6.3-astra`, `gpt-6.1-terra`, `gpt-6.2-sol`, GLM-5.4, GLM-5.3-Flash, DeepSeek V4.1 Flash 1017, Mistral Large 4가 표시되는지 확인한다.

전체 파일을 적용하면 `approval_policy = "never"`와 `sandbox_mode = "danger-full-access"`도 적용된다.
Codex가 실행한 셸 명령은 사용자 권한으로 파일과 네트워크에 접근한다.
앱과 Context7, grep_app의 도구는 기본 승인 모드가 `approve`이고 Lean 도구는 `prompt`다.
[OpenCode V2 설정](opencode.json)은 모든 작업과 리소스에 `allow`를 지정한다.
두 클라이언트의 유효 권한은 프로젝트 신뢰 및 조직 정책의 영향도 받는다.

- [Codex 설정 참조](https://developers.openai.com/codex/config-reference/)
- [OpenCode 권한](https://opencode.ai/docs/permissions/)

## Lean MCP 사용하기

[호스트별 플러그인](#호스트별-플러그인)에서 `lean-plugin@sinon`을 설치한다.
Node.js 24.6.0 이상에서 플러그인은 `NODE_USE_SYSTEM_CA=1`로 시스템 CA 인증서도 사용한다.
두 호스트의 Lean 도구 호출 제한은 420초다.
Codex의 Lean 시작 제한은 60초다.
Claude Code에서 같은 시작 제한이 필요하면 `MCP_TIMEOUT=60000 claude`로 실행하며, 이 값은 해당 세션의 모든 MCP 서버에 적용된다.
[Codex 설정](.codex/config.toml)의 `[plugins."lean-plugin@sinon".mcp_servers.lean]`은 도구 승인 모드를 `prompt`로 지정한다.

공식 Lean 스킬 9개는 별도 설치 없이 MCP의 `resources/list`로 찾고 `resources/read`로 읽을 수 있다.

`npx --yes --ignore-scripts @lean-plugin/mcp@lean-4.38.0`으로 실행하면 npm이 [Lean 런타임](https://github.com/ririnto/lean-plugin#choose-the-runtime)을 함께 설치한다.
`@lean-plugin/runtime`은 공통 모듈 패키지 `@lean-plugin/runtime.part1`과 `@lean-plugin/runtime.part2`, 현재 플랫폼에 맞는 실행 파일 패키지를 사용한다.
기본 설치에서는 Lean을 따로 다운로드하거나 `LEAN_SYSROOT`를 설정할 필요가 없다.

서버가 요구하는 버전과 일치하는 기존 Lean nightly를 사용할 때만 `LEAN_SYSROOT`를 지정한다.
값은 `bin/lean`과 `bin/lake`가 있는 배포본 루트의 절대 경로다.
Codex는 `env_vars`를 통해 사용자가 지정한 값만 전달한다.
서버는 이 경로를 우선하며 값이 비어 있거나 잘못되어도 npm 런타임으로 재시도하지 않는다.

`lake-manifest.json`과 `lakefile.toml` 또는 `lakefile.lean`이 있는 승인된 Lake 프로젝트 루트에서 호스트를 시작한다.
Claude Code는 `CLAUDE_PROJECT_DIR`로 프로젝트를 고정한다.
Codex는 기본적으로 MCP 서버를 시작한 디렉터리를 사용하며, 스레드 밖에서는 이 경로가 `CODEX_HOME`일 수 있다.
한 프로젝트로 고정하려면 해당 루트에서 `LEAN_PLUGIN_PROJECT="$(pwd -P)" codex`를 실행한다.

Lake는 프로젝트 코드를 실행할 수 있다.
Codex에서 프로젝트와 도구별로 실행을 승인할 수 있을 때만 `LEAN_PLUGIN_PROJECT`를 해제하고 `LEAN_PLUGIN_ALLOW_PROJECT_SELECTION=1 codex`로 시작한다.
두 변수를 함께 설정하면 고정한 프로젝트만 사용할 수 있다.
다른 프로젝트를 선택하려면 `lean_diagnostics`, `lean_verify`, `lean_open_verification` 호출 시 `project`에 승인된 Lake 프로젝트의 절대 경로를 지정한다.
`lean_diagnostics`의 `file`은 선택한 프로젝트 루트 기준의 상대 경로다.
현재 디렉터리가 Lake 프로젝트가 아니면 테스트용 프로젝트로 대신 검사를 실행하지 않는다.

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
cp -i .freehand/AGENTS.template.md "$freehand_dir/AGENTS.md"
freehand mcp list
```

템플릿은 `agent-desktop`, `agent-browser`, `ddgs`, `context7`, `rea`, `codegraph`를 등록한다.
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

저장소 루트에서 실행한다.
대상에 로컬 지침이나 심볼릭 링크가 있다면 복사 전에 내용을 확인하고 보존할 항목을 병합한다.

```sh
claude_dir="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
codex_dir="${CODEX_HOME:-$HOME/.codex}"
mkdir -p "$claude_dir" "$codex_dir" "$HOME/.cursor/rules"
cp -i .claude/AGENTS.template.md "$claude_dir/CLAUDE.md"
cp -i .codex/AGENTS.template.md "$codex_dir/AGENTS.md"
cp -i .cursor/rules/pstack-models.mdc "$HOME/.cursor/rules/pstack-models.mdc"
```

새 세션을 시작하면 각 클라이언트가 사용자 지침을 읽는다.
Codex 사용자 디렉터리에 비어 있지 않은 `AGENTS.override.md`가 있으면 그 파일이 우선한다.

## Claude Code 자동 압축 설정

[Claude Code 설정](.claude/settings.json)에서 `env.CLAUDE_CODE_MAX_CONTEXT_TOKENS`, `autoCompactWindow`, `modelSettings`의 모델별 `autoCompactWindow`를 사용자 설정에 병합한다.
컨텍스트 상한은 372,000토큰이고 기본 자동 압축 기준은 272,000토큰이다.
GPT 모델은 기본값과 같고, Claude Haiku는 128,000토큰이다.
나머지 Claude 모델과 GLM, MAI-Code, DeepSeek, Mistral, Nemotron, Gemini 모델은 샘플에 등록된 모델 ID별로 372,000토큰을 지정한다.
이 샘플에서 `haiku` 별칭은 `gpt-6-luna`를 가리키므로 `claude-haiku-5-5`와 달리 272,000토큰을 적용한다.

## 호스트별 플러그인

[Claude Code 설정](.claude/settings.json)은 `codex-app-server@sinon`을 활성화한다.
Codex용 `sinon` 마켓플레이스와 [Codex 설정](.codex/config.toml)에는 이 플러그인이 없다.
이전에 Codex에 설치했다면 `codex plugin list --json`에서 설치 ID를 확인하고 `codex plugin remove codex-app-server@sinon`으로 해당 사본만 제거한다.

두 호스트는 [Lean](https://github.com/ririnto/lean-plugin)과 [TLA+](https://github.com/ririnto/tlaplus-plugin)를 `sinon` 마켓플레이스에서 설치한다.
처음 설치할 때는 사용하는 호스트에서 `sinon`을 먼저 등록한다.

| 호스트 | 마켓플레이스 등록 | Lean 설치 | TLA+ 설치 |
| --- | --- | --- | --- |
| Codex | `codex plugin marketplace add https://github.com/ririnto/sinon.git --ref main` | `codex plugin add lean-plugin@sinon` | `codex plugin add tlaplus-plugin@sinon` |
| Claude Code | `claude plugin marketplace add https://github.com/ririnto/sinon.git#main` | `claude plugin install lean-plugin@sinon` | `claude plugin install tlaplus-plugin@sinon` |

기존 사용자는 [마켓플레이스를 갱신](https://github.com/ririnto/sinon#update-installed-plugins)하고 이전 Git 설치본의 `tlaplus-plugin@sinon`을 업데이트한다.
Codex에서 기존 `[mcp_servers.lean]`과 `[mcp_servers.lean.env]`를 제거하고 플러그인의 승인 설정은 유지한다.
`created-by-me-remote`의 `lean-mcp`, `lean-plugin`, `tlaplus-plugin`은 비활성 상태로 둔다.
`codex mcp list --json`에서 `lean`과 `tlaplus`가 각각 한 번만 나타나는지 확인한다.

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
cp .claude/statusline.ts "$dest/"
cp .claude/statusline/*.ts .claude/statusline/providers.json "$dest/statusline/"
```

다음 항목을 사용자 [`settings.json`](.claude/settings.json)에 병합한다.

- `statusLine`

`subagent-row` mod는 하위 에이전트 행에 컨텍스트 막대와 경과 시간을 그린다.
Claude Code는 `.claude/skills/` 바로 아래의 plugin 폴더를 이 저장소의 세션에서마다 읽는다.
다른 저장소에서도 쓰려면 사용자 `skills` 폴더로 복사한다. 사용자 사본이 있으면 이 저장소에서는 사용자 사본이 우선한다.

```sh
mkdir -p "$HOME/.claude/skills"
cp -R .claude/skills/subagent-row "$HOME/.claude/skills/"
```

Claude Code를 재시작한다.

Claude Code 상태줄은 조회 결과를 최대 800ms 동안 기다린다.
조회가 늦으면 마지막으로 저장한 사용량을 표시하고, 캐시가 비어 있으면 기본 상태줄을 표시한다.
별도 프로세스가 상태줄을 표시한 뒤에도 캐시 갱신을 이어간다.
30분이 지난 사용량에는 조회 시각을 UTC로 표시한다.

## Codex CLI 상태줄 설치

```sh
codex_dir="${CODEX_HOME:-$HOME/.codex}"
mkdir -p "$codex_dir/statusline"
cp -i .codex/statusline.ts "$codex_dir/statusline.ts"
cp -i .codex/statusline/*.ts .codex/statusline/providers.json "$codex_dir/statusline/"
```

저장소의 `.codex/statusline`은 `.claude/statusline`을 가리키는 심볼릭 링크다.
설치 명령은 공급자 파일을 Codex 설정 디렉터리에 복사하므로 Claude Code를 설치하지 않아도 된다.

Claude Code와 Codex CLI 상태줄은 `~/.cache/statusline/usage.sqlite`에서 사용량을 공유한다.
같은 공급자와 인증 정보 조합의 갱신은 한 프로세스만 수행한다.
기본 캐시 유효 시간은 30초다.
서버가 더 늦은 재시도 시각을 반환하면 그 값을 우선한다.
다른 세션은 갱신을 기다리지 않고 남아 있는 사용량을 표시한다.
Codex의 상태줄 MCP 서버는 1초 응답 제한에 여유를 두고 최대 800ms 동안 조회 결과를 기다린다.
조회가 늦으면 마지막으로 저장한 사용량을 표시하고, 캐시가 비어 있으면 기본 상태줄을 표시한다.
Codex는 사용량 SQLite를 WAL 모드로 전환하고 읽기 전용 연결로 마지막 저장값을 조회한다.
데이터베이스를 읽을 때 SQLite가 쓰기 잠금을 보고하면 데이터베이스와 롤백 저널 또는 WAL이 안정적인 짝인지 확인한다.
검증한 파일의 비공개 임시 복사본에서 SQLite로 마지막 커밋 값을 복구하고, 미커밋 WAL 프레임은 복사하지 않는다.
잠긴 이전 캐시가 일반 롤백 모드이고 복사하는 동안 저널과 WAL이 모두 없으면, 검증한 비공개 데이터베이스 복사본에서 사용량을 조회한다.
외부에서 미커밋 페이지가 디스크에 기록된 뒤 저널을 삭제하거나 저널링을 끄면, 복사본만으로 커밋 여부를 확인할 수 없다.
복구할 수 없거나 데이터베이스를 읽을 때 다른 오류가 발생하면 같은 인증 정보로 별도 저장한 마지막 사용량을 표시한다.
두 경로에서 모두 값을 읽을 수 없으면 기본 상태줄을 표시한다.
별도 프로세스가 캐시 갱신을 이어가므로 Codex를 닫아도 이미 시작한 갱신은 저장할 수 있다.
갱신 프로세스는 SQLite 쓰기 잠금과 갱신 권한이 풀리기를 최대 2분 동안 기다린다.
30분이 지난 사용량에는 조회 시각을 UTC로 표시한다.
기존 설치 갱신할 때는 두 상태줄과 `statusline/`의 모듈을 함께 다시 복사한다.

다음 설정은 사용자 [`config.toml`](.codex/config.toml)에 병합한다.
이미 `[features]`가 있으면 해당 테이블에 `tui_extensions_statusline`만 추가하거나 갱신한다.
`CODEX_HOME`이 지정되어 있지 않으면 `$HOME/.codex`를 사용한다.

```toml
[features]
tui_extensions_statusline = true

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

Codex는 상태줄 MCP 서버를 별도로 실행하므로 서버의 `env`에 `NODE_USE_SYSTEM_CA`를 지정한다.
이미 해당 `env` 테이블이 있으면 기존 키를 유지하고 `NODE_USE_SYSTEM_CA`만 추가하거나 갱신한다.

Codex CLI를 실행하는 환경에 `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN` 중 하나가 이미 설정되어 있다면, `[mcp_servers.statusline]`의 기존 `env_vars` 목록에 사용할 변수 이름을 추가한다.
다음 예시는 `COPILOT_GITHUB_TOKEN`을 추가한 경우다.

```toml
env_vars = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "MINIMAX_API_KEY", "MISTRAL_API_KEY", "ZHIPU_API_KEY", "COPILOT_GITHUB_TOKEN"]
```

`GH_TOKEN`이나 `GITHUB_TOKEN`을 사용한다면 예시의 마지막 이름을 해당 이름으로 바꾼다.
`config.toml`에는 변수 이름만 적는다.
Codex는 선택한 변수의 값을 상태줄 MCP 프로세스에 전달한다.
Codex CLI를 재시작한다.

## 개발 검증

| 바꿀 항목 | 수정할 파일 | 다시 생성 |
| --- | --- | --- |
| Codex에서 표시하는 모델과 컨텍스트 상한 | [Codex 선택기 정책](.codex/models.yaml) | `pnpm generate:model-catalog` |
| 프록시 라우트, 모델, 컨텍스트 기본값 | [모델 설정](cliproxyapi/models.yaml) | `pnpm generate:cliproxyapi` |
| 프록시 공통 설정, Codex 모델 제외, 요청 필터 | [프록시 재정의](cliproxyapi/config.overrides.yaml) | `pnpm generate:cliproxyapi` |

`pnpm generate`는 프록시 샘플, Codex 카탈로그, pstack 에이전트 파일을 갱신한다.
두 생성기는 각 디렉터리의 `models.yaml`을 따로 읽는다.
프록시 생성기는 [CLIProxyAPI의 main 샘플](https://github.com/router-for-me/CLIProxyAPI/blob/main/config.example.yaml)에 로컬 설정을 적용한다.
`pnpm check:cliproxyapi`와 `pnpm check:model-catalog`는 시스템 임시 디렉터리 아래에 작업 디렉터리를 만들어 생성 결과를 파일로 쓰고 포맷한 뒤 추적 파일과 비교한다.
차이가 나면 추적 파일을 변경하지 않고 종료 상태 1을 반환한다.

### Codex 선택기 정책

[로컬 YAML 정책](.codex/models.yaml)의 `models`에서 모델별 설정을 편집한다.
중복 키, 복합 키, YAML 별칭과 사용자 정의 태그는 사용할 수 없다.
`pnpm generate:model-catalog`는 [공식 models.json](https://raw.githubusercontent.com/openai/codex/refs/heads/main/codex-rs/models-manager/models.json)을 읽어 [.codex/model_catalog.json](.codex/model_catalog.json)을 만든다.
Codex는 생성된 파일을 읽는다. 생성기는 설치된 사용자 설정을 변경하지 않는다.

공식 원본을 `models.json`으로 저장해 두면 의존성 설치 후 네트워크 없이 생성하고 검사할 수 있다.
생성 결과를 다시 원본으로 쓰면 이미 제외한 모델을 찾을 수 없다.

```sh
pnpm generate:model-catalog ./models.json
pnpm check:model-catalog ./models.json
pnpm generate:model-catalog - --check < ./models.json
node --test tests/model-catalog.test.ts
```

Codex 선택기에서 Luna의 `max`만 빼려면 `.codex/models.yaml`에 다음과 같이 설정한다.
기존 `models` 목록에서 해당 모델의 항목만 수정한다.
이 설정은 CLIProxyAPI의 요청을 변경하지 않는다.

```yaml
models:
  - slug: gpt-6-luna
    exclude-effort: [max]
```

`supported_reasoning_levels`에는 추론 강도 이름이나 `effort`와 `description`을 가진 객체를 순서대로 적는다.
`exclude-effort`는 모델별 재정의 후 적용하며 결과 파일에는 남지 않는다.
지원하지 않는 강도, 중복된 값, 빈 목록이나 모든 강도를 제외하는 설정은 거부한다.
기본 강도를 제외하려면 같은 항목의 `default_reasoning_level`에 남은 강도 하나를 지정한다.
잘못된 입력이나 검사 실패는 기존 선택기 파일을 덮어쓰지 않는다.

- `slug`는 각 입력 안에서 고유해야 한다. 같은 모델의 설정은 필드별로 덮어쓰며 배열은 통째로 교체한다.
- `excluded-models`에 공식 원본의 ID를 적으면 해당 모델이 빠진다. 재정의보다 제외가 우선한다.
- 남은 GPT 계열의 이전 버전과 업그레이드 대상이 있는 모델은 기본적으로 숨긴다. 명시적으로 표시하려면 `visibility: list`를 쓴다.
- 추가 모델은 첫 공식 모델을 바탕으로 원본 최대 우선순위 번호 다음부터 정책 순서대로 배치한다. 경로별 입력 형식과 도구 제한은 명시한다.
- `defaults.context_window`는 상속하는 컨텍스트의 상한이다. 모델별 `context_window`와 `prefer_websockets`는 공통 기본값보다 우선한다.

### 프록시 모델 설정

- Codex OAuth 모델별 컨텍스트 한도는 `cliproxyapi/models.yaml`의 `oauth.codex.model-settings`에서 모델 이름과 `max-context-length`로 설정한다.
- 프록시에서 제외할 Codex 모델의 정확한 ID는 `cliproxyapi/config.overrides.yaml`의 `oauth.excluded-models.codex`에 적는다.
- 프록시 라우트는 모델별 `max-context-length`를 사용하고, 생략하면 프록시의 `defaults.max-context-length`를 사용한다.
- 같은 별칭의 요청 값이 다르면 프록시 생성기는 가장 작은 값을 사용하고 경고를 출력한다.
- 공식 카탈로그에 같은 별칭이 있으면 프록시는 원본 모델의 최대값도 적용한다.
- `efforts`는 지원하는 값을 낮은 값부터 적는다.
- 프록시 YAML에서 반복되는 `efforts` 목록은 `<<: &이름`으로 정의하고 `<<: *이름`으로 재사용한다.
- 공급자 라우트 키에는 샘플 값만 두고 실제 키는 설치한 설정에 넣는다.

다른 저장소로 생성기와 테스트를 옮기려면 [Codex 카탈로그 생성기 복사 가이드](docs/copy-model-catalog.md)를 참고한다.

### 프록시 재정의

| 키 | 적용 방식 |
| --- | --- |
| `anchor` | 일치시킬 업스트림 텍스트 블록 |
| `comment: true` | 원래 내용을 주석으로 남기고 아래에 새 값 추가 |

`pnpm generate:agents`는 [upstream pstack 에이전트](https://github.com/cursor/plugins/tree/main/pstack/agents)의 Markdown을 가져와 `.codex/agents/`의 `poteto-agent.toml`과 `comment-sicko.toml`을 갱신한다.
갱신한 TOML을 사용자 설정으로 적용하려면 `${CODEX_HOME:-$HOME/.codex}/agents/`에 복사한다.

기여 시 [공통 개발 지침](.agents/engineering.md)을 참고한다.
[package.json](package.json)에 지정된 Node.js와 pnpm을 사용한다.
`git-sync` 테스트에는 uv, Python 3.11 이상, Git, `fd` 또는 `fdfind`가 필요하다.
`poe check:test`는 임시 Git 저장소에서 [.local/bin/git-sync](.local/bin/git-sync)를 실행한다.

```sh
pnpm install --frozen-lockfile
node --test tests/model-catalog.test.ts
uv run --locked poe check:test
pnpm pre-push
```

[CI](.github/workflows/checks.yml)는 `pnpm install --frozen-lockfile`과 `pnpm pre-push`만 실행한다.
`node --test tests/model-catalog.test.ts`와 `poe check:test`는 로컬에서 실행한다.
