# 변경 이력 (Changelog)

`proto-fsd`(`fsd`)의 주요 변경 사항을 기록한다.

---

## [0.2.0] - 2026-11-30

실제 대규모 프로젝트(50개 이상 요구사항, 330회 이상 에이전트 실행)에서 확인된 **토큰 과다 소모, 다회차 질문 왕복, 검증 중복 실행**을 줄이고, 에이전트 지원과 사용량·일관성 추적성을 높였다.

### 추가된 기능 (Added)
- **QA 에이전트 확인 명령과 최종 판정 명령 분리 (`verify.agentCommand`)**: `fsd.config.json`에 `verify.agentCommand`를 선택 지정할 수 있다. 설정하면 QA 에이전트 프롬프트에는 가벼운 대상 확인 명령(예: `e2e/{id}` 단독 실행)만 안내해 에이전트 세션 안의 전체 회귀 스위트 중복 실행·타임아웃을 막고, 바깥 게이트만 전체 `verify.command`로 최종 판정한다.
- **`agy`(Antigravity CLI) 에이전트 어댑터 및 MCP 연결 인식**: `claude`, `codex`에 더해 `agy`를 역할별 에이전트 및 `--agent agy`로 사용할 수 있다(`src/agents/agy.ts`, `src/agents/mcp.ts`).
- **세밀한 사용량(Usage) 텔레메트리 기록**: `.fsd/runs/*.json`의 `usage`에 `cachedInputTokens`(프롬프트 캐시 히트 토큰), `reasoningTokens`(추론/사고 토큰), `toolCalls`(Codex 내부 도구·명령 실행 횟수)를 추가로 기록한다.

### 개선 및 버그 수정 (Changed & Fixed)
- **`--agent` 강제 지정 시 타 에이전트 모델명 전달 방지**: `fsd tick <spec|dev|verify|audit> --agent <이름>`으로 원래 역할과 다른 에이전트를 지정했을 때 기존 역할에 설정된 모델 이름이 그대로 전달되어 호출이 실패하던 문제를 고쳤다.
- **스펙 초안 증발 방지 (`spec` 노드)**: 화면 디자인이 필요한 요구사항에서 디자인 언어(`design/ui.md`, `design/ux.md`)가 아직 없을 때 질문 대기를 걸더라도, 에이전트가 작성한 `specs/<ID>/spec.json` 초안을 버리지 않고 보존해 다음 사이클 프롬프트(`이전 초안`)로 이어받는다.
- **스펙 다회차 질문 병합 규칙 강화 (`skills/spec-writer.md`)**: Claude·Codex 모두 질문 전에 계약과 인수 조건 끝까지(`off`/`mock` 설정, 스키마 대조 포함) 시뮬레이션하고, 선택지 하위 2차 경계 조건 및 외부 참고 문서 미발견 시의 본문 동작 질문을 단 한 회차에 묶어 묻도록 규칙을 보강했다.
- **QA 실행 범위 및 샌드박스 제약 가이드 보강 (`skills/qa.md`)**: 세션 내부에서 수백 개 파일의 전체 회귀 스위트를 반복 실행하지 않도록 명시하고, 미연결 모듈의 공개 진입점 기준 및 샌드박스 제약(로컬 포트·DB 소켓 `EPERM`, 브라우저 미기동 등)에서 질문·계약 우회 없이 바깥 게이트에 판정을 맡기도록 정리했다.
- **산출물 폴더 지문(`dirHash`)에서 빌드 폴더 제외**: `e2e/` 등 하위 폴더에 `target`, `node_modules`, `.git`이 생겨도 산출물 해시가 오염되지 않게 제외했다(`src/spec.ts`).

---

## [0.1.0] - 2026-11-20

- **그래프 기반 자율 개발 루프 첫 공개**: 요구사항 등록·동기화(`sync`, `relink`), 스펙(`spec`), 디자인(`design` — Penpot/Figma/HTML 및 UI·UX 2관점 승인·명문화 축적), 구현(`dev` — 단독 및 백엔드·프론트엔드 병렬), 검증(`verify` — QA 검사 계획 대조, `byCommand` 지원, E2E 실행), 교차 감사(`audit` — 원문 인용 대조) 및 비용 집계(`cost`).
- **Linear 입력 어댑터**: `fsd init`, `fsd pull` 및 마크다운 이스케이프 차이를 무시하는 내용 지문(`contentHash`) 도입.
