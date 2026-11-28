# #1040 PoC 평가 원자료 (기준 vs 최종)

- 기준(Before): `8bc99a61f75e274b55fe337b31520d959d6f9d4c` — PoC 브랜치 분기점
- 최종(After): `bfc917cf8c258027799c313fbb7af12432f12090` — `codex/1040-regional-buildings` 끝 (색·높이 + 박공)
- 하드웨어: Chrome 158, Intel Arc 140V, ANGLE D3D11 (`gpu.json`, 셰이더 중앙 픽셀 `[255,0,0,255]`, GL 오류 0)
- 경로: #1094와 동일. C172, 정북, 정오, 추적 카메라 피치 −0.55rad, 1280×720, `balanced`, 자세 고정 후 프레임당 2m씩 120프레임(240m).
  송도 (37.38820, 126.65464) 220·110m, 성산리 (33.461, 126.932) 220·100·45m.
- 회차: 지역마다 base→final, final→base, base→final 순서로 3회차.

## 파일

- `<region>-<stage>-<alt>-<pass>.json`: 구간별 원자료. `samples` 열은 rAF 간격(ms), 드로 콜, 삼각형, 로딩 여부(0/1).
  `sinceNavigationMs`는 페이지 진입부터 타일 목록이 3초 연속 안정될 때까지(첫 고도 구간에서만 페이지 진입 포함).
- `summary.json`: `summarize.mjs` 출력. 회차별 값과 3회차 중앙값·범위.
- `startup-recheck.json`: 기준/최종을 교대로 8번씩 페이지 진입→`startupReady` 시간만 다시 잰 값.
- `<region>-<stage>-<alt>-1.png`: 1회차 경로 끝 화면. `crop-*.png`: 같은 위치를 1:1로 잘라 왼쪽 기준, 오른쪽 최종.
- `*-flight.json`: 자세 고정 해제 후 정북 45m/s로 약 1초 물리 비행 결과.

## 재현

두 커밋을 각각 체크아웃해 `npm ci`, `npm run build` 후:

```sh
node serve.mjs <checkout> <base-dist> <final-dist>          # 5391=기준, 5392=최종
CHROME_PATH=<chrome> GPU_ANGLE=d3d11 node measure.mjs <checkout>
node summarize.mjs
```

스크립트는 결과를 `out/`에 쓴다. 이 브랜치에는 `out/` 내용을 루트에 올렸다.

## 측정 한계

측정 중 같은 PC에서 다른 게임 프로세스가 실행 중이었다. 프레임 간격은 vsync 배수(8.4/11.1/16.7/25ms)로 양자화되고 회차 간 변동이 크다.
