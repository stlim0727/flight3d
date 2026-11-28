# 송도·성산리 건물 비교 재현

Flight3d #1094의 하드웨어 Chrome 측정 원본이다. 기준은 `8bc99a61`, 색·높이는 `16f21598`, 박공은 `9816cc89`이다. 각 커밋의 깨끗한 체크아웃에서 Node 22.23.2로 `npm ci`와 `npm run build`를 실행해 세 개의 dist 디렉터리를 준비한다.

## 같은 경로 보기

이 디렉터리에서 아래 명령을 실행한다. 첫 번째 인수는 Vite가 설치된 Flight3d 체크아웃이다. 뒤의 세 인수는 순서대로 기준, 색·높이, 박공 빌드이다.

```sh
node preview.mjs <checkout> <base-dist> <style-dist> <gable-dist>
```

브라우저에서 `http://127.0.0.1:5283/approach?region=seongsan&alt=45`를 연다. 포트 5281·5282·5283이 각 단계다. `region=songdo`는 송도 220·110m, `region=seongsan`은 성산리 220·100·45m를 사용했다. 페이지에서 지도가 준비되면 측정과 같은 정오, 하향 추적 시점과 240m 경로를 재생한다.

## 측정 재현

서버를 켜 둔 상태에서 위 파일들을 빈 결과 디렉터리에 복사한 뒤, 그곳에서 실행한다. Windows에서 `CHROME_PATH`는 설치된 Chrome 실행 파일, `GPU_ANGLE`은 `d3d11`로 설정한다. 하드웨어 접근과 셰이더 readPixels 검사가 필요하다.

```sh
node measure.mjs <checkout>
node summarize.mjs
node footprints.mjs <baseline-checkout> <gable-checkout>
```

- 각 경로 JSON에는 출발·도착 시각, 좌표, 카메라, 렌더 설정, 타일 키, 건물 형상 집계 및 120개 프레임이 들어 있다. 프레임 열은 차례로 rAF 간격(ms), 전체 드로 콜, 전체 삼각형, 로딩 여부(0/1)다.
- `metrics.json`에는 모든 단계·회차에서 로딩이 끝난 동일 위치의 프레임만 사용한다. 각 회차의 중앙값·p95를 구한 뒤 세 회차의 중앙값과 범위를 기록한다. 세 단계 순서는 회차마다 순환한다.
- `*-flight.json`은 경로 비교와 별도로 물리를 풀고 C172에 정북 45m/s의 초기 속도를 준 뒤 약 1초 동안 관찰한 결과다. PNG는 고정 경로 첫 회차의 종점이다.
- `footprints.json`은 같은 지도 데이터를 평평한 표고 10m 위에 다시 생성한 검사다. 삼각분할 전 수평 윤곽과 안뜰 좌표의 일치, 경계에서 잘린 조각과 인접 타일의 대응 경계선 높이를 검사한다. 브라우저에서 지형과 수면 마스킹을 거친 뒤의 건물 수는 각 경로 JSON에 있다.
