# 송도·성산리 접근 비행의 건물 스타일과 렌더링 비용

송도는 **지역 높이와 중립색 평지붕**을 기본으로 유지하고, 성산리는 **현재의 단순 저층 건물에 한해 박공**을 유지하는 편이 좋다. 성산리 100m에서는 앞쪽 건물의 두 지붕면을 구별할 수 있고, 45m에서는 처마와 용마루가 만드는 높이 차가 뚜렷하다. 220m에서는 색·높이가 마을 전체의 인상을 결정하고 박공은 개별 건물을 찾아봐야 읽힌다. 이 세 고도는 이 경로에서 관찰한 시점이다.

## 렌더링 비용

세 값은 순서대로 기준 [`8bc99a61`](https://github.com/stlim0727/flight3d/commit/8bc99a61f75e274b55fe337b31520d959d6f9d4c), 색·높이 [`16f21598`](https://github.com/stlim0727/flight3d/commit/16f2159895254be8fa87fc427724e3dd20df78ed), 박공 [`9816cc89`](https://github.com/stlim0727/flight3d/commit/9816cc892816b09d15ecb0a85ff46719124eda92)다. 각 회차에서 같은 위치의 120프레임으로 지표를 구하고, 세 회차의 중앙값을 표에 실었다.

| 경로 · 해발고도 | 프레임 중앙값 (ms) | p95 (ms) | 드로 콜 중앙값 | 장면 삼각형 중앙값 |
|---|---|---|---|---|
| 송도 220m | 11.0 → 12.2 → 11.1 | 18.8 → 22.7 → 16.7 | 196 → 196 → 196 | 837,012 → 842,968 → 842,856 |
| 송도 110m | 11.4 → 11.1 → 11.0 | 23.1 → 23.0 → 16.6 | 195 → 195 → 196 | 837,012 → 842,856 → 842,856 |
| 성산리 220m | 11.1 → 11.0 → 11.0 | 13.0 → 13.6 → 13.4 | 191 → 191 → 191 | 808,312 → 807,489 → 808,285 |
| 성산리 100m | 11.1 → 11.1 → 11.1 | 12.9 → 13.3 → 13.1 | 190 → 190 → 190 | 807,690 → 806,979 → 807,887 |
| 성산리 45m | 10.9 → 11.2 → 11.0 | 14.8 → 13.2 → 13.5 | 189 → 189 → 189 | 806,911 → 806,160 → 806,884 |

각 칸의 증감 순서는 **프레임 중앙값(ms) / p95(ms) / 드로 콜 / 장면 삼각형**이다.

| 경로 | 색·높이 증가분 | 박공 증가분 | 기준 대비 누적 |
|---|---|---|---|
| 송도 220m | +1.2 / +3.9 / 0 / +5,956 | −1.1 / −6.0 / 0 / −112 | +0.1 / −2.1 / 0 / +5,844 |
| 송도 110m | −0.3 / −0.1 / 0 / +5,844 | −0.1 / −6.4 / +1 / 0 | −0.4 / −6.5 / +1 / +5,844 |
| 성산리 220m | −0.1 / +0.6 / 0 / −823 | 0 / −0.2 / 0 / +796 | −0.1 / +0.4 / 0 / −27 |
| 성산리 100m | 0 / +0.4 / 0 / −711 | 0 / −0.2 / 0 / +908 | 0 / +0.2 / 0 / +197 |
| 성산리 45m | +0.3 / −1.6 / 0 / −751 | −0.2 / +0.3 / 0 / +724 | +0.1 / −1.3 / 0 / −27 |

건물 상세 메시만 세면 송도는 세 단계 모두 **5,562개·80,890삼각형**이다. 성산리는 **1,292개 중 199개**에 박공이 생겨 **16,379 → 17,175삼각형**이 된다. 지붕 하나당 4개씩, 총 **+796**이다. 성산리 세 고도 모두 박공 추가 전후 드로 콜은 같았다. 송도 220m에서 같은 색·높이 빌드의 p95는 회차에 따라 19.4~45.2ms였다. 장면 전체의 삼각형과 프레임 시간은 회차마다 달라졌고, 이 측정으로 박공의 일관된 프레임 시간 증감은 분리할 수 없었다. [회차별 범위와 원자료](https://github.com/stlim0727/flight3d/blob/bccd166b094fdba3201d45224275edcdf458e9b7/metrics.json)

## 고도별 화면

| 경로 | 기준 | 색·높이 | 박공 추가 |
|---|---|---|---|
| 송도 220m | ![송도 220m 기준](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/songdo-base-220-1.png) | ![송도 220m 색·높이](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/songdo-style-220-1.png) | ![송도 220m 박공 추가](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/songdo-gable-220-1.png) |
| 송도 110m | ![송도 110m 기준](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/songdo-base-110-1.png) | ![송도 110m 색·높이](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/songdo-style-110-1.png) | ![송도 110m 박공 추가](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/songdo-gable-110-1.png) |
| 성산리 220m | ![성산리 220m 기준](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/seongsan-base-220-1.png) | ![성산리 220m 색·높이](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/seongsan-style-220-1.png) | ![성산리 220m 박공 추가](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/seongsan-gable-220-1.png) |
| 성산리 100m | ![성산리 100m 기준](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/seongsan-base-100-1.png) | ![성산리 100m 색·높이](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/seongsan-style-100-1.png) | ![성산리 100m 박공 추가](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/seongsan-gable-100-1.png) |
| 성산리 45m | ![성산리 45m 기준](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/seongsan-base-45-1.png) | ![성산리 45m 색·높이](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/seongsan-style-45-1.png) | ![성산리 45m 박공 추가](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/seongsan-gable-45-1.png) |

송도에서는 220m부터 평행한 아파트 열과 그 사이 낮은 동들이 구별된다. 지도에 등록된 고층은 기준 화면에도 보인다. 색·높이 적용 후 밝은 지붕과 중층 높이 분포가 달라졌고, 110m에서는 가까운 동의 지붕과 외벽이 화면 대부분을 차지한다. 동일한 지면으로 생성한 주변 9개 타일에서 추정·지도 높이를 합친 90백분위는 43→45m, 99백분위는 두 버전 모두 137m였다.

성산리는 220m에서 밝은 중립색 지붕이 먼저 보인다. 이 지도 릴리스의 성산리 표본에서는 주택으로 태그된 피처가 드물어 파랑·초록·주황의 지역 팔레트 효과를 확인할 수 없었다. 저공에서는 같은 색이어도 용마루 양쪽의 명암과 처마선이 달라진다. 아래는 각 고도의 원본에서 같은 위치를 1:1로 자른 비교다. 왼쪽은 색·높이만 적용한 평지붕, 오른쪽은 박공이다. [성산리 색 속성 조사](https://github.com/stlim0727/flight3d/pull/1103)

| 220m | 100m | 45m |
|---|---|---|
| ![220m 지붕](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/seongsan-220-roof.png) | ![100m 지붕](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/seongsan-100-roof.png) | ![45m 지붕](https://raw.githubusercontent.com/stlim0727/flight3d/bccd166b094fdba3201d45224275edcdf458e9b7/seongsan-45-roof.png) |

## 지도 윤곽과 적용 범위

두 지역의 실제 z14 3×3 타일을 표고 10m에 다시 생성해 수평 꼭짓점을 대조했다. 송도 6,553개 폴리곤과 안뜰 3개, 성산리 1,294개 폴리곤의 외곽·안뜰 좌표가 기준과 일치했다. 타일 경계에 닿은 조각은 송도 374개, 성산리 24개로 모두 평지붕이었다. 인접 타일에서 양 끝점이 일치하는 경계선 95쌍·11쌍은 양쪽 지붕 높이가 1cm 이내에서 일치했다. 실제 비행 장면에서는 지형·수면 필터가 추가로 적용된다. [윤곽·경계 검사](https://github.com/stlim0727/flight3d/blob/bccd166b094fdba3201d45224275edcdf458e9b7/footprints.json)

송도 아파트에 박공을 확대할 근거는 없다. 성산리의 단순하고 길쭉한 저층 건물에 현재 규칙을 유지하고, 새 지역에서도 먼저 높이·색과 지도 태그를 검증하는 것을 권한다. 100m 이하 저공 접근에 실익이 있는 후보지만, 이번 비교로 전 세계에 공통인 고도 전환점을 정하기는 어렵다. 다른 지역에 대한 박공 일괄 확대는 보류한다.

## 재현 조건

- C172, 정북, 정오, 추적 카메라 피치 −0.55rad, 수직 시야각 54°, 1280×720, balanced, 그림자 켬. 송도 (37.38820, 126.65464), 성산리 (33.46100, 126.93200)에서 각각 정북 240m. 정해진 자세로 렌더 프레임당 2m씩 120번 이동했다. 시뮬레이션 시간은 구간마다 1.30~2.42초 전진했고 포커스 강제 처리는 쓰지 않았다.
- 지역·단계마다 별도로 220m에서 자세 고정을 풀고 정북 초기 속도 45m/s로 확인했다. 여섯 차례 모두 물리 비행 약 1초 동안 44.6~46.8m 전진했고 충돌은 없었다.
- Chrome 158, Intel Arc 140V, ANGLE D3D11. WebGL2 셰이더 중앙 픽셀은 `[255,0,0,255]`, GL 오류는 0이었다. [GPU 원본](https://github.com/stlim0727/flight3d/blob/bccd166b094fdba3201d45224275edcdf458e9b7/gpu.json)
- 매 회차 첫 220m 구간은 페이지 진입부터 상세·원거리 건물 및 지형·영상·수면 로딩이 끝나 타일 목록이 안정될 때까지 송도 15.1~31.2초, 성산리 11.2~21.0초를 제외했다. 이후 고도 변경 때는 약 4.0~4.3초를 제외했다. 단계 순서는 기준→색·높이→박공, 색·높이→박공→기준, 박공→기준→색·높이로 순환했다. 45개 구간의 5,400프레임 모두 동일 위치 비교에 포함됐다. [측정 스크립트와 로컬 재현 방법](https://github.com/stlim0727/flight3d/tree/bccd166b094fdba3201d45224275edcdf458e9b7)
