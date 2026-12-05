# Flight3d

**비행 시뮬레이터를 설치 없이 브라우저에서.** 이 저장소는 Three.js와 Vite로 만든 실시간 3D 비행 시뮬레이터입니다. 활주로에서 이륙해 해안 상공을 선회하고, PAPI 글라이드패스를 따라 접근하거나, 히말라야의 짧은 활주로에 내려앉을 수 있습니다.

[▶️ 바로 비행하기](https://stlim0727.github.io/flight3d/) · [✈️ 비행 링크 선택기](https://stlim0727.github.io/flight3d/flights.html) · [🏗️ 아키텍처](ARCHITECTURE.md)

![Cockpit with sunlight and shadows](cockpit_sunlight_showcase.png)

## 한 편의 비행

해가 낮게 걸린 활주로에서 엔진이 회전수를 올립니다. 기체는 단순히 화면 위를 움직이는 물체가 아닙니다. 고도와 속도에 따라 공기 밀도가 바뀌고, 양력과 항력이 함께 작동하며, 착지 장치는 노면 충격을 흡수합니다. 실속, 윙드롭, 지상효과, 역추진, 엔진 고장까지 같은 물리 상태 위에서 이어집니다.

조종석 창틀이 만드는 그림자가 계기판 위를 지나가고, PFD·ND·EICAS가 같은 상태를 다른 언어로 보여줍니다. 카메라를 바꾸면 조종석 시야, 추적 시점, 날개 끝, 관제탑, 착지 장치, 드론, 탑다운 중 원하는 위치에서 같은 비행을 다시 볼 수 있습니다.

무엇을 하든 `Esc`로 한 번 멈춰 기체·지형·시나리오·언어를 다시 고를 수 있습니다. 데모 비행은 자동으로 비행하지만, 조종 입력이 들어오는 순간 바로 사람에게 넘깁니다.

## 비행할 곳

- **Boeing 737-800** — 66톤 여객기, CFM56 터보팬의 스풀업 지연, 유압 레이트 제한, 역추진과 고장 시뮬레이션
- **Cessna 172 Skyhawk** — 가벼운 고익 훈련기, 고정 착지 장치, 느긋한 회전 특성
- **F-16 Fighting Falcon** — 전투기 비행과 미션, 유인 조종석과 텔레메트리 기반 착지 장치

무대는 태평양 연안 국제공항, 인천, 네온 시티, 계곡, 그리고 **룩라 공항(VNLK)**입니다. 룩라의 527m 활주로는 11.7% 경사와 2,845m 고도를 품고 있으며, 실제 SRTM 고도와 위성 텍스처를 씁니다. 바다는 Gerstner 파도와 선박의 항적을 따라 움직입니다.

## 시작하기

```bash
git clone https://github.com/stlim0727/flight3d.git
cd flight3d
npm ci
npm run dev
```

브라우저에서 `http://localhost:5173/`을 열면 됩니다. Node.js 22.23.2 이상이 필요합니다.

바로 특정 비행으로 들어가고 싶다면 [비행 링크 선택기](https://stlim0727.github.io/flight3d/flights.html)에서 기체·지형·시나리오를 고르세요. URL은 `?aircraft=C172&terrain=coastal&scenario=approach` 형태입니다. AI 파일럿 미션은 같은 선택기에서 재생 링크와 읽을 수 있는 파일럿 코드를 함께 제공합니다. 자세한 인자는 [비행 URL 문서](docs/flight-urls.md)에 있습니다.

## 손에 익히기

- `W/S`, `A/D`, `Q/E` — 피치, 롤, 요
- `=`/`-` — 스로틀, `X`/`Z` — TOGA/아이들
- `F`/`V` — 플랩, `G` — 착지 장치, `B` — 스포일러, `R` — 역추진
- `1`–`8` — 카메라, 마우스 드래그 — 시야 이동
- `P` — 자동 데모, `M` — 오디오, `Esc` — 로비

전체 키 목록은 게임 내 안내에서 확인할 수 있습니다.

## 개발자에게

이 프로젝트는 물리 코어를 순수한 상태 기계로 두고 렌더링·UI·오디오를 그 위에 얹습니다. 핵심 규칙은 [AGENTS.md](AGENTS.md)와 [개발 문서](docs/development/)에, 좌표계와 힘의 부호는 [ARCHITECTURE.md](ARCHITECTURE.md)에 있습니다. 기여 전에는 저장소 지침에 따라 작업 트리와 PR 흐름을 확인하세요.

```bash
npm run check    # 구문 및 CI 액션 검사
npm test         # 단위 테스트
npm run build    # 배포용 빌드
```

브라우저 비행 시나리오는 별도 설정이 필요하며 기본 CI에 포함되지 않습니다. WebGL/3D 검증에는 하드웨어 GPU 가속이 필요하고, 자세한 절차는 [브라우저 GPU 문서](docs/development/browser-gpu.md)와 [CI 문서](docs/development/ci.md)에 있습니다. 멀티플레이어는 [문서](docs/multiplayer.md)와 [호스트 설정](host/SETUP.md)을 참고하세요.

## 라이선스

코드는 [MIT](LICENSE)입니다. 외부 3D 모델과 음원은 각각의 라이선스를 따르며, F-16 애셋은 **CC BY-NC-SA 4.0(비상업용 전용)**입니다. 자세한 내용은 [CREDITS.md](CREDITS.md)와 [F-16 문서](docs/development/f16.md)에 있습니다.
