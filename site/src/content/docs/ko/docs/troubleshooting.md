---
title: 문제 해결
description: 직접 운영하는 OpenRecommender 서버에서 추천 결과가 비거나 모델이 없을 때, 요청이 거부되거나 Docker 컨테이너가 시작되지 않을 때 원인을 찾고 해결하는 방법을 안내합니다.
---

서버가 시작되지 않으면 [Docker 컨테이너 점검](#docker-컨테이너가-시작되지-않을-때)부터 하세요. 서버가 실행 중이라면 상태를 확인하거나 증상에 해당하는 항목을 선택하세요.

- [추천 목록이 비어 있음](#추천-결과가-비어-있을-때)
- [개인화 추천이 나오지 않음](#개인화-추천이-나오지-않을-때)
- [HTTP 오류 또는 요청 거부](#요청이-거부될-때) · [재시도 중 409 충돌](#재시도-중-충돌이-발생할-때)
- [재시작 후 시청 기록이 사라짐](#재시작-후-시청-이력이-사라졌을-때)

**상태 확인부터 하기.** 예제는 Bash 또는 Zsh 터미널에서 curl로 8787 포트의 로컬 서버를 확인합니다. 원격 서버에는 HTTPS 주소를 사용하세요. 서버를 시작한 터미널에서 실행하거나 비밀 관리 도구에서 같은 `ADMIN_KEY`를 환경 변수로 불러오세요. 관리 키 없이 시작했다면 별도의 관리 키를 설정하고 기존 데이터베이스를 연결해 다시 시작하세요.

```sh
curl -sS -w '\nHTTP %{http_code}\n' http://127.0.0.1:8787/admin/status \
  -H "Authorization: Bearer $ADMIN_KEY"
```

HTTP 200이면 관리 키로 접근할 수 있습니다. `personalized`, `modelVersion`, `usage`를 확인하세요. 연결이 안 되면 호스트와 포트를 확인하거나 [컨테이너 상태를 점검하세요](#docker-컨테이너가-시작되지-않을-때). HTTP 오류가 발생하면 상태 코드와 `code`, `requestId`를 기록하세요. 오류를 보고할 때는 키와 시청자 데이터를 제외하세요.

## 추천 결과가 비어 있을 때

HTTP 200 응답에 `"items":[]`와 `"strategy":"empty"`가 표시되면 추천 조건을 충족한 후보가 없다는 뜻입니다. 요청한 개수보다 적은 결과가 돌아오는 것도 정상입니다.

1. 먼저 `GET /admin/status`에서 `modelVersion`을 확인하세요. 모델이 있고 시청자에게 최근 28일 이력이 있다면 학습에 등장한 영상만 후보입니다. 이미 본 영상과 차단된 영상을 빼고 남는 영상이 있어야 합니다. 새 영상을 추가하려면 시청 기록을 수집하고 모델을 다시 학습하세요.
2. 모델이나 시청 기록이 없다면 인기 영상과 기본 추천 목록을 확인하세요. 새 `userId`로 테스트하면 이 방식을 확인할 수 있습니다. 인기 순위는 매시간 갱신됩니다.

:::caution[별도 테스트 데이터베이스를 사용하세요]
`PUT /admin/seed`는 기본 추천 목록 전체를 교체합니다. 아래 두 예제는 테스트 데이터를 저장하고 학습을 켭니다. 운영 프로젝트에서는 실행하지 마세요.
:::

아래 코드는 Docker로 별도 테스트 서버를 8791 포트에 시작합니다. 이미지가 없다면 [로컬 서버 설정](../api/)에서 이미지 준비 부분만 따라 하세요. 새 테스트 키는 `TEST_API_KEY`와 `TEST_ADMIN_KEY`에 저장합니다. 기존 키는 그대로 쓸 수 있습니다. 이후 실습도 같은 터미널에서 진행하세요.

```sh
generate_test_key() {
  docker run --rm open-recommender:local node -p 'require("node:crypto").randomBytes(32).toString("hex")'
}
TEST_API_KEY=$(generate_test_key)
TEST_ADMIN_KEY=$(generate_test_key)
API_KEY="$TEST_API_KEY" ADMIN_KEY="$TEST_ADMIN_KEY" \
  docker run --rm -d --name recommender-test -p 127.0.0.1:8791:8787 \
    -e API_KEY -e ADMIN_KEY open-recommender:local

TEST_URL=http://127.0.0.1:8791
curl -fsS -w '\n' --retry 5 --retry-all-errors --retry-delay 1 \
  -H "Authorization: Bearer $TEST_ADMIN_KEY" "$TEST_URL/admin/status"
```

상태 응답에서 `usage.items`가 0인 새 테스트 서버인지 확인하세요. 확인되면 같은 셸에서 기본 추천 목록을 설정하고 영상 두 편을 요청하세요.

```sh
curl -sS -w '\nHTTP %{http_code}\n' -X PUT "$TEST_URL/admin/seed" \
  -H "Authorization: Bearer $TEST_ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"items":["film-B","film-C"]}'

curl -sS -w '\nHTTP %{http_code}\n' "$TEST_URL/v1/recommendations" \
  -H "Authorization: Bearer $TEST_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"userId":"viewer","limit":2}'
```

두 요청 모두 HTTP 200이 반환되어야 합니다. 두 번째 응답에서 `"items":["film-B","film-C"]`와 `"strategy":"seed"`를 확인하세요.

## 개인화 추천이 나오지 않을 때

`GET /admin/status` 응답과 추천 응답을 비교하세요. `strategy`는 첫 번째 영상을 어떤 방식으로 골랐는지 알려 줍니다.

| 응답                                                               | 조치                                                                                                                                           |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `personalized: false`                                              | 학습이 꺼져 있습니다. `POST /admin/train`을 호출하면 프로젝트의 학습이 켜집니다. 운영 환경에 적용하기 전에 [추천 성능을 평가하세요](../data/). |
| `personalized: true`이고 `modelVersion: null`                      | 최근 28일간 차단되지 않은 영상을 본 기록이 있는지 확인하고 다시 학습하세요. 모델은 만료되거나 시청자 삭제로 초기화될 수 있습니다.              |
| 상태 조회에는 모델 버전이 있지만 추천 결과는 `popular` 또는 `seed` | 시청자 ID가 맞는지, 최근 28일 동안 저장된 시청 기록이 있는지 확인하세요.                                                                       |

[추천 결과가 비어 있을 때](#추천-결과가-비어-있을-때)에서 준비한 테스트 서버에 `viewer`가 `film-A`를 본 기록을 저장하세요. 이어서 `peer`가 `film-A` → `film-C` → `film-B` 순서로 본 기록을 저장하세요. 시청 시각이 같으면 이벤트 ID로 순서를 정합니다. 한 번 학습한 뒤 같은 조건으로 추천을 다시 요청합니다.

```sh
OCCURRED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
record_watch() {
  curl -sS -w '\nHTTP %{http_code}\n' "$TEST_URL/v1/events" \
    -H "Authorization: Bearer $TEST_API_KEY" \
    -H "Content-Type: application/json" --data @- <<JSON
{"eventId":"$1","userId":"$2","itemId":"$3","occurredAt":"$OCCURRED_AT"}
JSON
}
record_watch play-1 viewer film-A
record_watch play-2 peer film-A
record_watch play-3 peer film-C
record_watch play-4 peer film-B

curl -sS -w '\nHTTP %{http_code}\n' -X POST "$TEST_URL/admin/train" \
  -H "Authorization: Bearer $TEST_ADMIN_KEY"

curl -sS -w '\nHTTP %{http_code}\n' "$TEST_URL/v1/recommendations" \
  -H "Authorization: Bearer $TEST_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"userId":"viewer","limit":2}'
```

시청 기록을 처음 저장하면 각각 HTTP 201이 반환됩니다. 학습 응답에서 `"modelVersion":"v1"`을 확인하세요. HTTP 200이어도 `modelVersion: null`이면 학습은 끝났지만 사용할 수 있는 모델이 없다는 뜻입니다. 다시 학습하기 전에 시청 기록 저장 응답을 확인하세요.

`viewer`의 추천 응답에서 `"items":["film-C","film-B"]`와 `"strategy":"personalized"`를 확인하세요. `film-C`와 `film-B`가 한 번씩 등장했고 `film-C`가 `film-A`에 더 가까웠습니다. 임시 컨테이너를 시작했다면 모든 테스트를 마친 후 `docker stop recommender-test`로 정리하세요.

## 요청이 거부될 때

- **400** — `invalid_timestamp`가 반환되면 `occurredAt`에 시간대를 포함하고 서버 시계를 확인하세요. 서버 시각을 기준으로 28일 이상 지난 시청 기록이나 5분 넘게 앞선 시청 기록은 거부됩니다. `invalid_request`가 반환되면 `Content-Type: application/json` 헤더를 지정하고 지원하지 않는 필드를 제거하세요. `limit`은 1 이상 50 이하의 정수여야 합니다.
- **401** — `Authorization: Bearer` 헤더를 확인하고 현재 셸에 기존 키를 다시 불러오세요.
- **403** — `forbidden`이 반환되면 `API_KEY`는 `/v1` 요청에, `ADMIN_KEY`는 `/admin` 요청에 사용했는지 확인하세요. `user_deleted` 또는 `item_blocked`가 반환되면 해당 ID로 요청을 보내지 마세요.
- **413** — 요청 본문은 `/v1`에서 8 KiB, `/admin`에서 1 MiB를 넘지 않도록 줄이세요.
- **503** — 같은 입력으로 잠시 뒤 다시 시도하세요. 활성 모델의 무결성 검사에 실패해도 503이 반환됩니다. 실패가 반복되면 데이터베이스와 `trainedAt`, `modelVersion`을 확인한 뒤 저장된 시청 기록으로 다시 학습하세요.

새 시청 기록을 저장하면 HTTP 201과 `duplicate: false`가 반환됩니다. 추천과 관리 요청은 성공하면 HTTP 200을 반환합니다. 다른 오류는 [오류 목록](../api/#오류)을 참고하세요.

## 재시도 중 충돌이 발생할 때

HTTP 409 응답에 `idempotency_conflict`가 표시되면 같은 ID로 서로 다른 입력값을 보냈다는 뜻입니다. 새 작업에만 새 ID를 사용하세요.

- **시청 기록** — 처음 보낸 `eventId`, `userId`, `itemId`, `occurredAt`을 그대로 보내세요. 위 테스트에서는 `OCCURRED_AT`을 바꾸지 않고 `record_watch play-1 viewer film-A`만 다시 실행하세요. 서버가 처음 수신한 시점부터 28일 이내에 같은 요청을 보내면 HTTP 200과 `duplicate: true`가 반환됩니다.
- **추천** — `Idempotency-Key`, `userId`, `limit`을 그대로 유지하세요. 24시간 이내에 같은 요청을 다시 보내면 HTTP 200이 반환되고 사용량은 늘지 않습니다. 새 시청 기록이나 차단 내역에 따라 추천 결과는 달라질 수 있습니다.

## Docker 컨테이너가 시작되지 않을 때

`docker ps -a`를 실행해 이름이 같은 컨테이너가 있는지 확인하고 실행 중인 컨테이너의 포트도 살펴보세요. 시작할 때 이미 사용 중인 포트라는 오류가 나오면 호스트의 다른 포트를 사용하세요. 8787 포트를 이미 사용 중이라면 포트 매핑을 `-p 127.0.0.1:8790:8787`로 바꾸고 요청 URL에도 8790 포트를 사용하세요.

컨테이너가 바로 종료되면 시작 명령에서 `-d`를 빼고 다시 실행해 오류를 확인하세요. `API_KEY`가 설정됐는지, 두 키가 서로 다른지, 데이터 볼륨에 쓰기 권한이 있는지 확인하세요. 상태를 다시 조회해 HTTP 200이 반환되는지 확인하세요.

## 재시작 후 시청 이력이 사라졌을 때

`usage.events`와 `usage.recommendations`는 UTC 기준으로 매월 초에 초기화됩니다. 값이 0이어도 시청 기록이 남아 있을 수 있습니다. `usage.items`와 기존 시청자의 추천 결과를 재시작 전과 비교하세요.

예기치 않게 빈 데이터베이스가 열렸다면 쓰기를 중지하세요. 기존 볼륨을 다시 연결하고 `DB_PATH`를 확인하세요. Docker의 기본 경로는 `/data/recommender.sqlite`입니다. 볼륨이 사라졌다면 [검증한 백업을 새 파일로 복원하세요](../operations/#백업과-복원-연습). 트래픽을 다시 받기 전에 상태와 추천 결과를 확인하세요.

## AI 코딩 도구에 진단 요청하기

HTTP 상태와 응답의 `code`, `requestId`를 공유하세요. 인증 헤더와 데이터베이스 URL, 실제 시청 기록은 빼고 로그가 필요하면 오류가 난 부분만 첨부하세요.

```text
로컬 OpenRecommender 테스트 서버에서 이 오류가 났어. 첨부한 상태와 오류 코드로 가장 먼저 확인할 원인을 짚어 줘. 기존 프로젝트의 데이터와 설정을 바꾸기 전에, 상태 조회나 별도 테스트 컨테이너에서 확인할 수 있는 명령을 알려 줘.
```
