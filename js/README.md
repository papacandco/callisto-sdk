# callisto-sdk

Official Callisto messaging API SDK for JavaScript / TypeScript (Node 18+, ESM).

## Requirements

- **Node 18+** — the SDK uses the built-in global `fetch`, so no HTTP dependency is required.
- **ESM-first, CJS-compatible** — the package is `"type": "module"`. Prefer `import`; `require()` also works on Node 22+ (and via bundlers) thanks to a `default` export condition.
- **TypeScript types ship in the box** (`dist/index.d.ts`). No `@types/...` package needed.

## Install

```bash
npm install callisto-sdk
```

## Configuration

Create a client with `new CallistoClient(options)`:

```ts
import { CallistoClient } from "callisto-sdk";

const client = new CallistoClient({
  clientId: "your_client_id",
  apiKey: "your_api_key",
});
```

### Options

| Option             | Type      | Required | Default                             | Description                                                                                                        |
| ------------------ | --------- | -------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `clientId`         | `string`  | msg\*    | `process.env.CALLISTO_CLIENT_ID`    | Your API client id.                                                                                                |
| `apiKey`           | `string`  | msg\*    | `process.env.CALLISTO_API_KEY`      | Your API key (secret).                                                                                             |
| `baseUrl`          | `string`  | no       | `https://api.callistosignal.com/v1` | API base URL. Trailing slashes are stripped.                                                                      |
| `timeoutMs`        | `number`  | no       | `30000`                             | Per-request timeout in milliseconds (via `AbortController`).                                                       |
| `errorDsn`         | `string`  | no       | none                                | Error-reporting ingest DSN. Absent → error reporting is disabled (no-op). See [Error reporting](#error-reporting). |
| `captureUnhandled` | `boolean` | no       | `false`                             | Install a global `uncaughtException` / `unhandledRejection` handler.                                              |
| `environment`      | `string`  | no       | none                                | Optional tag attached to reported events as `context.environment`.                                                |
| `logsAccessKey`    | `string`  | no       | `process.env.CALLISTO_LOGS_ACCESS_KEY` | `pk_…` of a Logs API key. See [Logs](#logs).                                                                   |
| `logsSecret`       | `string`  | no       | `process.env.CALLISTO_LOGS_SECRET`  | `sk_…` of that Logs key.                                                                                           |
| `logsEndpoint`     | `string`  | no       | `https://logs.callistosignal.com/v1/logs` | Full OTLP/HTTP logs POST URL.                                                                                |
| `serviceName`      | `string`  | no       | `unknown_service`                   | `service.name` attached to shipped logs.                                                                           |
| `sendSourceContext` | `boolean` | no      | `true`                              | Attach masked source lines to reported stack frames. See [Source context](#source-context).                        |

\* `clientId` and `apiKey` are required **only for messaging** (SMS / OTP / WhatsApp / Notify / balance) and may be supplied via constructor options **or** environment variables. They are validated lazily: the client constructs fine without them (error reporting needs only a DSN), and a messaging call throws if they are still unresolved.

### Environment-variable fallbacks

Any option you omit is read from the environment:

| Env var               | Falls back for |
| --------------------- | -------------- |
| `CALLISTO_CLIENT_ID`  | `clientId`     |
| `CALLISTO_API_KEY`    | `apiKey`       |
| `CALLISTO_BASE_URL`   | `baseUrl`      |
| `CALLISTO_APP_ERROR_DSN`  | `errorDsn`     |
| `CALLISTO_CAPTURE_UNHANDLED` | `captureUnhandled` (truthy: `1`/`true`) |
| `CALLISTO_ENVIRONMENT` | `environment` |
| `CALLISTO_LOGS_ACCESS_KEY` | `logsAccessKey` |
| `CALLISTO_LOGS_SECRET` | `logsSecret` |
| `CALLISTO_LOGS_ENDPOINT` | `logsEndpoint` |
| `CALLISTO_SERVICE_NAME`, then `OTEL_SERVICE_NAME` | `serviceName` |
| `CALLISTO_SEND_SOURCE_CONTEXT` | `sendSourceContext` (`false` / `0` turns it off) |

Environment variables are read only where a `process.env` exists. In a browser or a worker there is none: the lookup returns nothing and the client is built from the options you pass, without a `ReferenceError`.

```ts
// With CALLISTO_CLIENT_ID and CALLISTO_API_KEY set in the environment:
const client = new CallistoClient();
```

### Authentication

Auth is **HTTP Basic**: the SDK sends `Authorization: Basic base64(client_id:api_key)` on every request. This is handled automatically — you never build the header yourself.

## Quick start

```ts
import { CallistoClient } from "callisto-sdk";

const client = new CallistoClient({
  clientId: "your_client_id",
  apiKey: "your_api_key",
});

// Check your balance
const balance = await client.balance.get();
console.log(`${balance.credit} ${balance.currency}`);

// Send an SMS
const result = await client.sms.send({
  sender: "Acme",
  to: "+2250700000000",
  message: "Welcome to Acme!",
});
console.log(result.status, result.recipient_count);
```

## Resources

The client exposes five resources: `client.balance`, `client.sms`, `client.otp`, `client.whatsapp`, and `client.notify`. All methods return `Promise`s.

### `balance`

#### `balance.get(params?)` → [`Balance`](#balance-1)

| Param      | Type                  | Required | Description                                              |
| ---------- | --------------------- | -------- | -------------------------------------------------------- |
| `format`   | `"full" \| "short"`   | no       | Response detail level. Defaults to `"full"`.             |
| `currency` | `string`              | no       | Currency to express the balance in.                      |

```ts
const balance = await client.balance.get({ format: "full", currency: "XOF" });
console.log(balance.credit, balance.currency);
```

### `sms`

#### `sms.send(params)` → [`SendSmsResult`](#sendsmsresult)

| Param          | Type                  | Required | Description                                              |
| -------------- | --------------------- | -------- | -------------------------------------------------------- |
| `sender`       | `string`              | yes      | Registered sender name shown to recipients.              |
| `to`           | `string \| string[]`  | yes      | One recipient (E.164) or an array of recipients.         |
| `message`      | `string`              | yes      | Message body.                                            |
| `notify_url`   | `string`              | no       | Webhook URL to receive delivery callbacks.               |
| `scheduled_at` | `string`              | no       | ISO 8601 timestamp to schedule delivery.                 |

```ts
const result = await client.sms.send({
  sender: "Acme",
  to: ["+2250700000000", "+2250700000001"],
  message: "Your order has shipped.",
});
console.log(result.status, result.recipient_count, result.available_credit);
```

Every send method (`sms.send`, `otp.send`, `notify.send`, `whatsapp.sendText`/`sendMedia`/`sendButtons`/`sendLocation`/`sendList`) takes an optional last argument `{ idempotencyKey }`, sent as the `Idempotency-Key` header. Retrying with the same key and the same params runs and bills the send only once for 24 hours; the retry gets the first answer back, so its `available_credit` dates from the first call. The same key with other params is refused (422), and a key whose first request is still running answers 409.

```ts
import { randomUUID } from "node:crypto";

const key = randomUUID(); // keep it with the order, reuse it on every retry
const result = await client.sms.send(
  { sender: "Acme", to: "+2250700000000", message: "Your code: 4821" },
  { idempotencyKey: key },
);
```

#### `sms.list(params?)` → [`Paginated<SmsMessage>`](#paginatedt)

| Param        | Type     | Required | Description                                     |
| ------------ | -------- | -------- | ----------------------------------------------- |
| `started_at` | `string` | no       | Filter: lower bound (ISO 8601).                 |
| `ended_at`   | `string` | no       | Filter: upper bound (ISO 8601).                 |
| `page`       | `number` | no       | Page number.                                    |
| `per_page`   | `number` | no       | Items per page.                                 |

```ts
const page = await client.sms.list({ page: 1, per_page: 50 });
for (const msg of page.items) {
  console.log(msg.id, msg.status);
}
```

#### `sms.getStatus(id)` → [`SmsMessage`](#smsmessage)

| Param | Type     | Required | Description     |
| ----- | -------- | -------- | --------------- |
| `id`  | `string` | yes      | SMS message id. |

```ts
const msg = await client.sms.getStatus("sms_abc123");
console.log(msg.status);
```

An id that does not exist, belongs to another organization or is not a UUID throws [`NotFoundError`](#error-handling) (HTTP 404), the same in all three cases.

### `otp`

#### `otp.send(params)` → [`SendOtpResult`](#sendotpresult)

| Param           | Type                        | Required | Description                                                        |
| --------------- | --------------------------- | -------- | ------------------------------------------------------------------ |
| `to`            | `string`                    | yes      | Recipient (E.164).                                                 |
| `message`       | `string`                    | yes      | Message template/body for the OTP.                                 |
| `sender`        | `string`                    | no       | Sender name.                                                       |
| `expired_in`    | `number`                    | no       | Expiry window in seconds.                                          |
| `type`          | [`OtpType`](#otptype)       | no       | Code charset: `digit`, `alpha`, or `alphanumeric`.                 |
| `digit_size`    | `number`                    | no       | Code length.                                                       |
| `provider`      | [`OtpProvider`](#otpprovider) | no     | Delivery channel: `sms` or `whatsapp`.                             |
| `instance_code` | `string`                    | cond.    | **Required when `provider` is `whatsapp`** — the SDK throws a `ValidationError` before the network call otherwise. |

> Note: `instance_code` is sent to the API as `instanceCode` on the wire; you always pass the snake_case `instance_code`.

```ts
import { OtpType, OtpProvider } from "callisto-sdk";

const otp = await client.otp.send({
  to: "+2250700000000",
  message: "Your Acme code is {{code}}",
  type: OtpType.Digit,
  digit_size: 6,
  expired_in: 300,
  provider: OtpProvider.Sms,
});
console.log(otp.id, otp.expires_at);
```

#### `otp.verify(params)` → [`VerifyOtpResult`](#verifyotpresult)

| Param    | Type     | Required | Description                          |
| -------- | -------- | -------- | ------------------------------------ |
| `otp_id` | `string` | yes      | The `id` returned by `otp.send`.     |
| `code`   | `string` | yes      | The code entered by the user.        |

```ts
const verify = await client.otp.verify({ otp_id: otp.id, code: "123456" });
console.log(verify.verified, verify.status);
```

#### `otp.getStatus(id)` → [`Otp`](#otp)

| Param | Type     | Required | Description |
| ----- | -------- | -------- | ----------- |
| `id`  | `string` | yes      | OTP id.     |

```ts
const status = await client.otp.getStatus("otp_abc123");
console.log(status.status, status.attempts);
```

#### `otp.list(params?)` → [`Paginated<Otp>`](#paginatedt)

| Param        | Type     | Required | Description                      |
| ------------ | -------- | -------- | -------------------------------- |
| `started_at` | `string` | no       | Filter: lower bound (ISO 8601).  |
| `ended_at`   | `string` | no       | Filter: upper bound (ISO 8601).  |
| `page`       | `number` | no       | Page number.                     |
| `limit`      | `number` | no       | Items per page. (This endpoint uses `limit`, not `per_page`.) |

```ts
const page = await client.otp.list({ page: 1, limit: 25 });
for (const otp of page.items) {
  console.log(otp.id, otp.status);
}
```

### `whatsapp`

WhatsApp messages are sent through an **instance**. Create one, fetch its QR code to link a device, then send messages using the instance `code`.

#### `whatsapp.createInstance(params)` → [`WhatsAppInstance`](#whatsappinstance)

| Param             | Type     | Required | Description                                             |
| ----------------- | -------- | -------- | ------------------------------------------------------- |
| `name`            | `string` | yes      | Human-friendly instance name.                           |
| `phone_number`    | `string` | no       | Phone number to bind to the instance.                   |
| `webhook_url`     | `string` | no       | Webhook URL for inbound/status callbacks.               |
| `idempotency_key` | `string` | no       | Key to make creation idempotent.                        |

```ts
const instance = await client.whatsapp.createInstance({
  name: "Acme Support",
  webhook_url: "https://acme.example/wa/webhook",
});
console.log(instance.code, instance.status);
```

#### `whatsapp.listInstances(page?)` → [`Paginated<WhatsAppInstance>`](#paginatedt)

| Param  | Type     | Required | Description                     |
| ------ | -------- | -------- | ------------------------------- |
| `page` | `number` | no       | Page number. Defaults to `1`.   |

```ts
const page = await client.whatsapp.listInstances(1);
console.log(page.items.map((i) => i.code));
```

#### `whatsapp.getInstance(code)` → [`WhatsAppInstance`](#whatsappinstance)

| Param  | Type     | Required | Description    |
| ------ | -------- | -------- | -------------- |
| `code` | `string` | yes      | Instance code. |

```ts
const instance = await client.whatsapp.getInstance("inst_abc123");
```

#### `whatsapp.getQr(code)` → `Record<string, unknown>`

Returns the raw QR-code payload used to link a device.

| Param  | Type     | Required | Description    |
| ------ | -------- | -------- | -------------- |
| `code` | `string` | yes      | Instance code. |

```ts
const qr = await client.whatsapp.getQr("inst_abc123");
```

#### `whatsapp.getStatus(code)` → `Record<string, unknown>`

Returns the raw connection/status payload for the instance.

| Param  | Type     | Required | Description    |
| ------ | -------- | -------- | -------------- |
| `code` | `string` | yes      | Instance code. |

```ts
const status = await client.whatsapp.getStatus("inst_abc123");
```

#### `whatsapp.listMessages(code, params?)` → [`Paginated<WhatsAppMessage>`](#paginatedt)

| Param        | Type     | Required | Description                      |
| ------------ | -------- | -------- | -------------------------------- |
| `code`       | `string` | yes      | Instance code.                   |
| `started_at` | `string` | no       | Filter: lower bound (ISO 8601).  |
| `ended_at`   | `string` | no       | Filter: upper bound (ISO 8601).  |
| `page`       | `number` | no       | Page number.                     |
| `per_page`   | `number` | no       | Items per page.                  |

```ts
const page = await client.whatsapp.listMessages("inst_abc123", { per_page: 50 });
```

#### `whatsapp.getMessage(messageId)` → [`WhatsAppMessage`](#whatsappmessage)

| Param       | Type     | Required | Description           |
| ----------- | -------- | -------- | --------------------- |
| `messageId` | `string` | yes      | WhatsApp message id.  |

```ts
const msg = await client.whatsapp.getMessage("wamsg_abc123");
```

#### `whatsapp.sendText(code, params)` → [`SendWaResult`](#sendwaresult)

| Param          | Type     | Required | Description                              |
| -------------- | -------- | -------- | ---------------------------------------- |
| `code`         | `string` | yes      | Instance code.                           |
| `to`           | `string` | yes      | Recipient (E.164).                       |
| `message`      | `string` | yes      | Text body.                               |
| `scheduled_at` | `string` | no       | ISO 8601 timestamp to schedule delivery. |

```ts
const res = await client.whatsapp.sendText("inst_abc123", {
  to: "+2250700000000",
  message: "Hello from Acme!",
});
```

#### `whatsapp.sendMedia(code, params)` → [`SendWaResult`](#sendwaresult)

| Param          | Type                                       | Required | Description                              |
| -------------- | ------------------------------------------ | -------- | ---------------------------------------- |
| `code`         | `string`                                   | yes      | Instance code.                           |
| `to`           | `string`                                   | yes      | Recipient (E.164).                       |
| `type`         | [`WhatsAppMediaType`](#whatsappmediatype)  | yes      | `image`, `video`, `document`, or `audio`.|
| `media_url`    | `string`                                   | yes      | Publicly reachable media URL.            |
| `caption`      | `string`                                   | no       | Caption shown with the media.            |
| `filename`     | `string`                                   | no       | File name (useful for documents).        |
| `scheduled_at` | `string`                                   | no       | ISO 8601 timestamp to schedule delivery. |

```ts
import { WhatsAppMediaType } from "callisto-sdk";

const res = await client.whatsapp.sendMedia("inst_abc123", {
  to: "+2250700000000",
  type: WhatsAppMediaType.Image,
  media_url: "https://acme.example/banner.png",
  caption: "New arrivals",
});
```

#### `whatsapp.sendButtons(code, params)` → [`SendWaResult`](#sendwaresult)

| Param          | Type                      | Required | Description                              |
| -------------- | ------------------------- | -------- | ---------------------------------------- |
| `code`         | `string`                  | yes      | Instance code.                           |
| `to`           | `string`                  | yes      | Recipient (E.164).                       |
| `body`         | `string`                  | yes      | Main message body.                       |
| `buttons`      | [`WaButton[]`](#wabutton) | yes      | Reply buttons (each `{ id, title }`).    |
| `header`       | `string`                  | no       | Optional header text.                    |
| `footer`       | `string`                  | no       | Optional footer text.                    |
| `scheduled_at` | `string`                  | no       | ISO 8601 timestamp to schedule delivery. |

```ts
const res = await client.whatsapp.sendButtons("inst_abc123", {
  to: "+2250700000000",
  body: "Confirm your order?",
  buttons: [
    { id: "yes", title: "Yes" },
    { id: "no", title: "No" },
  ],
});
```

#### `whatsapp.sendLocation(code, params)` → [`SendWaResult`](#sendwaresult)

| Param          | Type     | Required | Description                              |
| -------------- | -------- | -------- | ---------------------------------------- |
| `code`         | `string` | yes      | Instance code.                           |
| `to`           | `string` | yes      | Recipient (E.164).                       |
| `latitude`     | `number` | yes      | Latitude.                                |
| `longitude`    | `number` | yes      | Longitude.                               |
| `name`         | `string` | no       | Place name.                              |
| `address`      | `string` | no       | Place address.                           |
| `scheduled_at` | `string` | no       | ISO 8601 timestamp to schedule delivery. |

```ts
const res = await client.whatsapp.sendLocation("inst_abc123", {
  to: "+2250700000000",
  latitude: 5.3599,
  longitude: -4.0083,
  name: "Acme HQ",
  address: "Plateau, Abidjan",
});
```

#### `whatsapp.sendList(code, params)` → [`SendWaResult`](#sendwaresult)

| Param          | Type                                   | Required | Description                              |
| -------------- | -------------------------------------- | -------- | ---------------------------------------- |
| `code`         | `string`                               | yes      | Instance code.                           |
| `to`           | `string`                               | yes      | Recipient (E.164).                       |
| `body`         | `string`                               | yes      | Main message body.                       |
| `button_text`  | `string`                               | yes      | Text on the button that opens the list.  |
| `sections`     | [`WaListSection[]`](#walistsection)    | yes      | List sections (each with `title` + `rows`). |
| `header`       | `string`                               | no       | Optional header text.                    |
| `footer`       | `string`                               | no       | Optional footer text.                    |
| `scheduled_at` | `string`                               | no       | ISO 8601 timestamp to schedule delivery. |

```ts
const res = await client.whatsapp.sendList("inst_abc123", {
  to: "+2250700000000",
  body: "Pick a category",
  button_text: "Browse",
  sections: [
    {
      title: "Drinks",
      rows: [
        { id: "coffee", title: "Coffee", description: "Hot & fresh" },
        { id: "tea", title: "Tea" },
      ],
    },
  ],
});
```

### `notify`

#### `notify.send(params)` → [`NotifyResult`](#notifyresult)

Publishes a multi-channel notification under a `topic`. **At least one event block** (`email`, `sms`, `mobile_push`, `web_push`, `webhook`, `messaging`, or `real_time`) must be a non-empty array — otherwise the SDK throws a `ValidationError` before any network call.

| Param         | Type                        | Required | Description                                  |
| ------------- | --------------------------- | -------- | -------------------------------------------- |
| `topic`       | `string`                    | yes      | Notification topic.                          |
| `email`       | `Record<string, unknown>[]` | cond.\*  | Email events.                                |
| `sms`         | `Record<string, unknown>[]` | cond.\*  | SMS events.                                  |
| `mobile_push` | `Record<string, unknown>[]` | cond.\*  | Mobile push events.                          |
| `web_push`    | `Record<string, unknown>[]` | cond.\*  | Web push events.                             |
| `webhook`     | `Record<string, unknown>[]` | cond.\*  | Webhook events.                              |
| `messaging`   | `Record<string, unknown>[]` | cond.\*  | Messaging (e.g. SMS/WhatsApp) events.        |
| `real_time`   | `Record<string, unknown>[]` | cond.\*  | Real-time events.                            |

\* At least one event block must be a non-empty array.

```ts
const res = await client.notify.send({
  topic: "welcome",
  sms: [{ to: "+2250700000000", message: "Welcome to Acme!" }],
});
console.log(res.status, res.queued_events);
```

## Pagination

List methods return a `Paginated<T>`:

```ts
interface Paginated<T> {
  items: T[];
  total: number;
  per_page: number;
  current_page: number;
  next: number | null;      // next page number, or null on the last page
  previous: number | null;  // previous page number, or null on the first page
  total_pages: number;
}
```

Iterate the current page via `result.items`, and follow `result.next` to page forward:

```ts
let page = await client.sms.list({ per_page: 50 });
while (true) {
  for (const msg of page.items) {
    console.log(msg.id, msg.status);
  }
  if (page.next === null) break;
  page = await client.sms.list({ per_page: 50, page: page.next });
}
```

## Typed models

All models below are exported from the package root. Read models are typed but **tolerant**: they are plain structural interfaces, so any extra fields the API returns are simply ignored at runtime (no validation or stripping happens).

### Result models

#### `Balance`

| Field                     | Type      | Description                                  |
| ------------------------- | --------- | -------------------------------------------- |
| `credit`                  | `number`  | Available credit.                            |
| `currency`                | `string`  | Currency code.                               |
| `sms_price_local`         | `number?` | Per-message price for local SMS.             |
| `sms_price_international` | `number?` | Per-message price for international SMS.     |

#### `SendSmsResult`

| Field             | Type        | Description                              |
| ----------------- | ----------- | ---------------------------------------- |
| `total_amount`    | `number`    | Total cost of the send.                  |
| `available_credit`| `number`    | Remaining credit after the send.         |
| `status`          | `string`    | Overall send status.                     |
| `recipient_count` | `number`    | Number of recipients.                    |
| `scheduled`       | `boolean`   | Whether the send was scheduled.          |
| `messages`        | `unknown[]` | Per-message details.                     |

#### `SendOtpResult`

| Field        | Type                       | Description                          |
| ------------ | -------------------------- | ------------------------------------ |
| `id`         | `string`                   | OTP id (use with `otp.verify`).      |
| `provider`   | `string`                   | Delivery channel used.               |
| `recipient`  | `Record<string, unknown>`  | Recipient details.                   |
| `expires_at` | `string`                   | Expiry timestamp (ISO 8601).         |
| `expires_in` | `number`                   | Seconds until expiry.                |

#### `VerifyOtpResult`

| Field         | Type              | Description                          |
| ------------- | ----------------- | ------------------------------------ |
| `id`          | `string`          | OTP id.                              |
| `status`      | `string`          | OTP status.                          |
| `verified`    | `boolean`         | Whether the code was correct.        |
| `verified_at` | `string \| null`  | Verification timestamp, or `null`.   |

#### `SendWaResult`

| Field          | Type        | Description                          |
| -------------- | ----------- | ------------------------------------ |
| `id`           | `string`    | Message id.                          |
| `instance_id`  | `string`    | Instance the message was sent from.  |
| `recipient`    | `unknown`   | Recipient details.                   |
| `message_type` | `string`    | Message type (text, media, …).       |
| `status`       | `string`    | Send status.                         |
| `scheduled`    | `boolean`   | Whether the send was scheduled.      |
| `media_url`    | `string?`   | Media URL, when applicable.          |

#### `NotifyResult`

| Field            | Type      | Description                          |
| ---------------- | --------- | ------------------------------------ |
| `status`         | `string`  | Overall status.                      |
| `topic`          | `unknown` | Topic details.                       |
| `queued_events`  | `unknown` | Queued-event details.                |
| `topic_messages` | `unknown` | Topic message details.               |

### Read models

#### `SmsMessage`

| Field         | Type             | Description                |
| ------------- | ---------------- | -------------------------- |
| `id`          | `string`         | Message id.                |
| `sender_name` | `string \| null` | Sender name.               |
| `recipient`   | `string \| null` | Recipient number.          |
| `content`     | `string`         | Message body.              |
| `status`      | `string`         | Delivery status.           |
| `created_at`  | `string`         | Created timestamp.         |
| `updated_at`  | `string`         | Last-updated timestamp.    |

#### `Otp`

`getStatus` returns the OTP id as `otp_id`; list rows return it as `id`. Both fields are therefore optional on the interface — read whichever is populated for your call.

| Field         | Type             | Description                                    |
| ------------- | ---------------- | ---------------------------------------------- |
| `otp_id`      | `string?`        | OTP id (populated by `otp.getStatus`).         |
| `id`          | `string?`        | OTP id (populated by `otp.list` rows).         |
| `status`      | `string`         | OTP status.                                    |
| `recipient`   | `string \| null` | Recipient.                                     |
| `expires_at`  | `string \| null` | Expiry timestamp.                              |
| `verified_at` | `string \| null` | Verification timestamp.                        |
| `attempts`    | `number \| null` | Number of verification attempts.               |
| `created_at`  | `string \| null` | Created timestamp.                             |

#### `WhatsAppInstance`

| Field                   | Type             | Description                          |
| ----------------------- | ---------------- | ------------------------------------ |
| `id`                    | `string`         | Instance id.                         |
| `code`                  | `string \| null` | Instance code (used in send calls).  |
| `client_id`             | `string`         | Owning client id.                    |
| `name`                  | `string`         | Instance name.                       |
| `phone_number`          | `string \| null` | Bound phone number.                  |
| `phone_name`            | `string \| null` | Phone display name.                  |
| `status`                | `string`         | Connection status.                   |
| `billing_status`        | `string`         | Billing status.                      |
| `trial_days_remaining`  | `number`         | Trial days left.                     |
| `monthly_fee`           | `number`         | Monthly fee.                         |
| `messages_sent_today`   | `number`         | Messages sent today.                 |
| `messages_sent_month`   | `number`         | Messages sent this month.            |
| `daily_limit`           | `number`         | Daily message limit.                 |
| `last_message_at`       | `string \| null` | Last message timestamp.              |
| `webhook_url`           | `string \| null` | Configured webhook URL.              |
| `is_active`             | `boolean`        | Whether the instance is active.      |
| `created_at`            | `string`         | Created timestamp.                   |
| `updated_at`            | `string`         | Last-updated timestamp.              |

#### `WhatsAppMessage`

| Field                  | Type                              | Description                       |
| ---------------------- | --------------------------------- | --------------------------------- |
| `id`                   | `string`                          | Message id.                       |
| `instance_id`          | `string`                          | Instance id.                      |
| `client_id`            | `string`                          | Client id.                        |
| `client_api_id`        | `string \| null`                  | API client id.                    |
| `recipient`            | `string`                          | Recipient.                        |
| `recipient_name`       | `string \| null`                  | Recipient name.                   |
| `message_type`         | `string`                          | Message type.                     |
| `content`              | `string \| null`                  | Text content.                     |
| `media_url`            | `string \| null`                  | Media URL.                        |
| `media_mimetype`       | `string \| null`                  | Media MIME type.                  |
| `media_filename`       | `string \| null`                  | Media file name.                  |
| `extra_data`           | `Record<string, unknown> \| null` | Extra payload.                    |
| `direction`            | `string`                          | `inbound` / `outbound`.           |
| `status`               | `string`                          | Delivery status.                  |
| `whatsapp_message_id`  | `string \| null`                  | Provider message id.              |
| `error_code`           | `number \| null`                  | Error code, if failed.            |
| `error_message`        | `string \| null`                  | Error message, if failed.         |
| `retry_count`          | `number`                          | Retry count.                      |
| `is_billable`          | `boolean`                         | Whether the message is billable.  |
| `cost`                 | `number`                          | Message cost.                     |
| `sent_at`              | `string \| null`                  | Sent timestamp.                   |
| `delivered_at`         | `string \| null`                  | Delivered timestamp.              |
| `read_at`              | `string \| null`                  | Read timestamp.                   |
| `scheduled_at`         | `string \| null`                  | Scheduled timestamp.              |
| `created_at`           | `string`                          | Created timestamp.                |
| `updated_at`           | `string`                          | Last-updated timestamp.           |
| `processor_identifier` | `string \| null`                  | Processor identifier.             |

### Helper shapes

#### `WaButton`

| Field   | Type     | Required | Description       |
| ------- | -------- | -------- | ----------------- |
| `id`    | `string` | yes      | Button id.        |
| `title` | `string` | yes      | Button label.     |

#### `WaListSection`

| Field   | Type           | Required | Description       |
| ------- | -------------- | -------- | ----------------- |
| `title` | `string`       | yes      | Section title.    |
| `rows`  | `WaListRow[]`  | yes      | Section rows.     |

#### `WaListRow`

| Field         | Type      | Required | Description       |
| ------------- | --------- | -------- | ----------------- |
| `id`          | `string`  | yes      | Row id.           |
| `title`       | `string`  | yes      | Row title.        |
| `description` | `string?` | no       | Row description.  |

### `Paginated<T>`

See [Pagination](#pagination).

## Enums

All enums are exported from the package root.

### `MessageStatus`

| Member      | Value         |
| ----------- | ------------- |
| `Pending`   | `"pending"`   |
| `Sent`      | `"sent"`      |
| `Delivered` | `"delivered"` |
| `Failed`    | `"failed"`    |

### `OtpStatus`

| Member     | Value        |
| ---------- | ------------ |
| `Pending`  | `"pending"`  |
| `Verified` | `"verified"` |
| `Expired`  | `"expired"`  |
| `Failed`   | `"failed"`   |

### `OtpType`

| Member         | Value            |
| -------------- | ---------------- |
| `Digit`        | `"digit"`        |
| `Alpha`        | `"alpha"`        |
| `Alphanumeric` | `"alphanumeric"` |

### `OtpProvider`

| Member     | Value         |
| ---------- | ------------- |
| `Sms`      | `"sms"`       |
| `Whatsapp` | `"whatsapp"`  |

### `WhatsAppMediaType`

| Member     | Value         |
| ---------- | ------------- |
| `Image`    | `"image"`     |
| `Video`    | `"video"`     |
| `Document` | `"document"`  |
| `Audio`    | `"audio"`     |

## Error handling

All errors extend the base `CallistoError`, which carries:

- `message: string`
- `statusCode: number`
- `body: unknown` — the parsed response body, when available.

| Class                 | When it's thrown                                            |
| --------------------- | ---------------------------------------------------------- |
| `CallistoError`       | Base class for all SDK errors.                             |
| `AuthenticationError` | HTTP `401`.                                                |
| `ValidationError`     | HTTP `400` or `422` (also thrown locally for invalid input). |
| `NotFoundError`       | HTTP `404`.                                                |
| `RateLimitError`      | HTTP `429`. Also exposes `retryAfter?: number` (seconds, parsed from the `Retry-After` header). |
| `ApiError`            | Any other non-2xx status.                                  |
| `NetworkError`        | Transport failure (e.g. timeout/abort, DNS). `statusCode` is `0` and the original error is on `cause`. |
| `ConfigurationError`  | Invalid local configuration: missing messaging credentials on a messaging call, or a half/malformed Logs key or bad `logsEndpoint` at construction. `statusCode` is `0`. |

All error classes are exported from the package root.

```ts
import {
  CallistoClient,
  RateLimitError,
  ValidationError,
  NetworkError,
} from "callisto-sdk";

const client = new CallistoClient();

try {
  await client.sms.send({
    sender: "Acme",
    to: "+2250700000000",
    message: "Hello!",
  });
} catch (err) {
  if (err instanceof RateLimitError) {
    console.warn(`Rate limited. Retry after ${err.retryAfter ?? "?"}s`);
  } else if (err instanceof ValidationError) {
    console.error("Invalid request:", err.message, err.body);
  } else if (err instanceof NetworkError) {
    console.error("Network problem:", err.message, err.cause);
  } else {
    throw err;
  }
}
```

## Error reporting

The SDK ships an opt-in, Sentry-style error reporter. When you configure a **DSN**, the SDK auto-captures its own `CallistoError`s (API + network + client-side validation failures) and POSTs them to the Callisto error-tracking ingest endpoint. You can also report your application's own exceptions. Delivery is **background and best-effort** — it never delays, alters, or swallows the original error.

When no DSN is configured the reporter is a complete no-op: nothing is sent and the SDK behaves exactly as before.

### Enabling

Pass `errorDsn` (or set `CALLISTO_APP_ERROR_DSN`). The DSN **is** the full ingest POST URL, e.g. `https://app.callistosignal.com/ingest/<id>?key=<public_key>`. It must use `https`; plain `http` is accepted only for a local collector (`localhost`, `127.0.0.1`, `::1` or a `*.localhost` name). Any other DSN disables error reporting and prints one `console.warn` (which never shows the DSN):

```ts
const client = new CallistoClient({
  clientId: "your_client_id",
  apiKey: "your_api_key",
  errorDsn: "https://app.callistosignal.com/ingest/<id>?key=<public_key>",
  environment: "production", // optional, tagged as context.environment
});
```

### Environment variables

| Env var                      | Falls back for     | Notes                                       |
| ---------------------------- | ------------------ | ------------------------------------------- |
| `CALLISTO_APP_ERROR_DSN`         | `errorDsn`         | Absent → reporting disabled.                |
| `CALLISTO_CAPTURE_UNHANDLED` | `captureUnhandled` | Truthy (`1` / `true`) installs the handler. |
| `CALLISTO_ENVIRONMENT`       | `environment`      | Optional environment tag.                   |
| `CALLISTO_SEND_SOURCE_CONTEXT` | `sendSourceContext` | `false` / `0` stops sending source lines.  |

### Public API

```ts
client.captureException(error, level?, extra?); // level defaults to "error"
client.captureMessage("something happened", level?, extra?); // level defaults to "info"
client.setUser({ id: "u1", email: "a@b.com" }); // attach a user to subsequent events; pass null to clear
await client.close(); // flush in-flight reports (and remove any installed global handlers)
```

`level` is constrained to `fatal | error | warning | info` (anything else falls back to `error`). `extra` is merged into `context`. The reporter is also reachable directly as `client.errorReporter` for advanced use.

### Opt-in global handler

Set `captureUnhandled: true` (or `CALLISTO_CAPTURE_UNHANDLED=true`) **and** a DSN to install a global handler that captures uncaught errors at `level = "fatal"`:

```ts
const client = new CallistoClient({
  errorDsn: process.env.CALLISTO_APP_ERROR_DSN,
  captureUnhandled: true,
});
```

This registers `process.on("uncaughtException")` and `process.on("unhandledRejection")` **without removing any existing listeners** (it chains, preserving Node's default behavior). It is only installed in Node-like environments (where `process.on` exists); in browsers/workers it is silently skipped. `client.close()` removes the handlers the SDK added.

### PII / secrets guarantee

The reporter uses its **own** minimal `fetch` path straight to the DSN — never the main API transport — so it never inherits or transmits your credentials. It will **never** send your `clientId`, `apiKey`, the `Authorization` header, or the **outgoing request body** (which carries phone numbers and message content). Only the server's error `body`, `status_code`, HTTP `method`, and request `path` leave the process. This is enforced by tests.

### Source context

In Node, when the source file can be read, each frame of one of your own exceptions carries up to 10 source lines on each side of the failing line (`pre_context`, `context_line`, `post_context`). Every one of these lines is masked before it leaves the process; the secret part becomes `[Filtered]`:

- `sk_…` and `pk_…` keys (16+ hex characters), AWS access key ids (`AKIA…`);
- the token after `Bearer` (the word `Bearer` stays);
- the password in a URL (`postgres://user:[Filtered]@host`);
- a line holding `-----BEGIN … PRIVATE KEY-----` (the whole line);
- the value assigned with `=`, `==`, `===`, `=>` or `:` to a name that contains `secret`, `token`, `password`, `passwd`, `bearer`, `credential`, `signature`, `authorization`, `cookie` or `session`, or that has a `key` segment (`key`, `api_key`, `apiKey`, `ACCESS_KEY`, `x-api-key`, but not `keyboard` or `monkey`);
- any quoted string of 40 or more characters made only of `A-Z a-z 0-9 + / = _ -`.

Masking works by pattern, so it can miss a secret written in another shape. To send no source at all, set `sendSourceContext: false` (or `CALLISTO_SEND_SOURCE_CONTEXT=false`): frames then carry only the function, file and line. Frames of the SDK's own transport errors never carry source.

## Logs

The SDK can ship your application's own log lines to **callisto-logs** (Monitoring → Logs in the dashboard), without an OpenTelemetry SDK. Records are batched and sent in the background; a log call never throws and never waits on the network. If you already run an OpenTelemetry SDK or Collector, keep using it: this is for apps that do not.

> **Server only.** The Logs secret (`sk_…`) is a write key for your whole organization. Never put it in code that runs in a browser: anyone can read it from the bundle. In a web page (`window` and `document` defined, outside Node), `new CallistoLogger(...)` with a secret throws a `ConfigurationError` ("Callisto Logs secrets must not be used in a browser"), and `CallistoClient` turns its logger off with one `console.warn`. Ship browser logs through your own backend.

### Create a Logs key

In the dashboard, open **Organization → API keys** (or **Monitoring → Logs → Ingest keys**) and create a key with the **Logs** scope. You get an access key (`pk_` + 32 hex characters) and a secret (`sk_` + 48 hex characters). A Logs key is not a messaging key: callisto-logs refuses messaging credentials, and the messaging API refuses a Logs key. The SDK never sends one where the other belongs.

### Configuration

| Option          | Env var                                       | Default                                   | Meaning                                         |
| --------------- | --------------------------------------------- | ----------------------------------------- | ----------------------------------------------- |
| `logsAccessKey` | `CALLISTO_LOGS_ACCESS_KEY`                    | none                                      | `pk_…` of the Logs key                          |
| `logsSecret`    | `CALLISTO_LOGS_SECRET`                        | none                                      | `sk_…` of that key                              |
| `logsEndpoint`  | `CALLISTO_LOGS_ENDPOINT`                      | `https://logs.callistosignal.com/v1/logs` | full POST URL                                   |
| `serviceName`   | `CALLISTO_SERVICE_NAME`, then `OTEL_SERVICE_NAME` | `unknown_service`                     | resource `service.name`                         |
| `environment`   | `CALLISTO_ENVIRONMENT`                        | none                                      | resource `deployment.environment.name`          |
| `flushTimeout`  | —                                             | `5000`                                    | upper bound of `flush()` / `close()`, in ms     |

An explicit option wins over the environment variable.

- No key and no secret: logging is **disabled** and every call is a cheap no-op (no timer, no request).
- `logsEndpoint` must be an absolute `https` URL. Plain `http` is accepted only for a local collector: `localhost`, `127.0.0.1`, `::1` or a `*.localhost` name.
- Only one of the two, a value that is not `pk_` + 32 lowercase hex / `sk_` + 48 lowercase hex, an endpoint that breaks the rule above, or a secret in a browser: `new CallistoLogger(...)` throws a `ConfigurationError`, so a typo cannot silently lose every log. (`ConfigurationError` extends `CallistoError`; the transport throws it too when messaging credentials are missing.) Error messages never contain the key, the secret or the endpoint.
- On `CallistoClient`, the same mistakes never stop the client: a bad Logs configuration (options or `CALLISTO_LOGS_*`) must not break SMS or OTP. `client.logs` is then a disabled logger and the client prints one `console.warn` that says why, without the key or the secret. Check `client.logs.isEnabled` if you need to know.

### Quick start

Standalone, without messaging credentials:

```ts
import { CallistoLogger } from "callisto-sdk";

const logger = new CallistoLogger({
  logsAccessKey: process.env.CALLISTO_LOGS_ACCESS_KEY,
  logsSecret: process.env.CALLISTO_LOGS_SECRET,
  serviceName: "checkout",
  environment: "production",
});

logger.info("order paid", { order_id: 42, paid: true });
logger.warn("stock low", { sku: "A-12", left: 3 });
logger.error("payment refused", { provider: "hub2", attempt: 2 });
logger.log("debug", "cart recalculated", { items: [1, 2, 3] });

// Before the process exits:
await logger.close();
```

On the messaging client, the same logger is `client.logs`, built from the Logs options (and env vars) given to the client. It is a no-op when no Logs key resolves, and `client.close()` closes it:

```ts
const client = new CallistoClient({
  clientId: "your_client_id",
  apiKey: "your_api_key",
  logsAccessKey: "pk_…",
  logsSecret: "sk_…",
  serviceName: "checkout",
});

client.logs.info("sms queued", { to_country: "CI" });
await client.close(); // also flushes and closes client.logs
```

Methods: `debug`, `info`, `warn`, `error`, `fatal` (each `(message, attributes?)`), `log(level, message, attributes?)`, `flush()`, `close()`, plus `isEnabled` and `droppedCount()` for diagnostics.

- `message` is converted to a string (truncated to 32 768 characters).
- `attributes` is a flat or nested object. Strings, booleans, numbers (integers are sent as OTLP integers, `BigInt` too), `null` (dropped), arrays, `Map`/`Set` and nested objects are supported; a `Date` is sent as its ISO string, anything else is stringified. String values are truncated to 8 192 characters (at every level), at most 128 attributes are kept per record, each nested list, set or map keeps its first 128 elements (the rest is dropped), nesting deeper than 5 levels is stringified as JSON with the same limits, cut at 8 192 characters, and one record encodes at most **2 048** values in total (scalars and containers, across all attributes and levels; an object reused in several places counts each time). Once that budget is spent, containers are cut short and the remaining attributes are dropped.

### Trace correlation

Two attribute keys tie a log line to a trace, and so to an error issue (which carries `context.trace.trace_id`):

- `trace_id`: 32 hex characters, any case, not all zeros;
- `span_id`: 16 hex characters, not all zeros.

When valid, they are moved to the record's `traceId` / `spanId` (lowercased). When invalid, they stay as ordinary attributes.

```ts
logger.error("charge failed", {
  trace_id: "5b8efff798038103d269b633813fc60c",
  span_id: "eee19b7ec3c1b174",
  order_id: 42,
});
```

### Delivery

- Records wait in an in-memory queue of at most **2 000** records. When it is full, new records are dropped and counted (`droppedCount()`).
- A batch is sent as soon as **100** records are queued, every **5 s** otherwise (an `unref`'d timer, so it never keeps your process alive), and on `flush()` / `close()`. A request holds at most 500 records or about 1 MB of JSON. The body is OTLP/HTTP JSON, uncompressed.
- `429` and `503` are retried after `Retry-After` (capped at 60 s, 5 s when absent); network errors and timeouts (10 s per request) after 1 s, then 5 s. A batch is dropped after 3 failed attempts. `400`, `413`, `415` and other statuses drop the batch without retry.
- After a `401` or `403` (bad key, plan without logs, suspended plan), sending pauses for **60 s**: queued and new records are dropped during the pause, then sending resumes.
- `flush()` and `close()` are bounded by `flushTimeout` (5 s by default) and never reject. When the event loop drains, open loggers get one last flush, but a process that exits explicitly (`process.exit`, a signal, a serverless handler returning) must `await logger.close()` first or lose what is still queued.
- The logger's own failures are swallowed: they never throw, never go to the error reporter and are never logged through the logger.

There is no framework adapter (winston, pino) in this version; call the logger directly or from your own transport.

### Do not log secrets

**Do not log passwords, tokens, card numbers or other secrets.** The SDK sends what you give it, and callisto-logs stores it as received: nothing is masked. Remove secrets and personal data you do not need before logging (platform terms, CGU 7.6).

## Auth

`callisto-sdk/auth` is the client for **Callisto Auth**, the sign-in service for the users of your own apps (Cloud → Auth in the dashboard). It has two halves that share nothing but the project:

- **Client side** (browser or web view): `CallistoAuth`, with the **publishable** key (`apk_…`). Never put the secret key in a browser.
- **Server side** (your Node backend): `createVerifier`, `requireTrust`, and the MCP helpers. They only need the project's public keys.

```ts
import { CallistoAuth, browserStorage } from "callisto-sdk/auth";

const auth = new CallistoAuth({
  url: "https://auth.callistosignal.com",
  projectRef: "abcdefghij12",          // Cloud → Auth → your project
  publishableKey: "apk_…",
  storage: browserStorage(),           // default: memory only
});
```

Add your site to the project's allowed origins (Settings), or the browser blocks the calls.

### Sign in

```ts
await auth.signUp({ email, password, displayName });
await auth.signIn({ email, password });

const { challengeId } = await auth.emailOtp.start({ email });
await auth.emailOtp.verify({ challengeId, code });

const phone = await auth.phoneOtp.start({ phone: "+2250707070707", channel: "whatsapp" });
await auth.phoneOtp.verify({ challengeId: phone.challengeId, code });

await auth.signInWithMagicLink({ email, redirectTo: "https://app.example.com/auth/callback" });
auth.signInWithSocial("google", "https://app.example.com/auth/callback");
```

`redirectTo` must be one of the project's registered redirect URLs. A magic link and a social sign-in come back to it with the tokens in the URL **fragment**; read them on that page and clean the URL:

```ts
const session = await auth.sessionFromUrl();   // null when there is nothing to read
history.replaceState(null, "", location.pathname);
```

Links that leave from a browser navigation (the social redirect, the e-mailed link) cannot send the `X-Callisto-Key` header, so they carry the project as `?p=<ref>`. The SDK builds them for you (`auth.socialUrl(provider, redirectTo)`).

### Session and refresh

```ts
const token = await auth.getAccessToken();      // refreshed shortly before it expires
fetch("/api/orders", { headers: { Authorization: `Bearer ${token}` } });

const off = auth.onAuthStateChange((event, session) => { /* signed_in | refreshed | signed_out */ });
await auth.signOut();
```

The refresh token **rotates on every use**, and a rotated token presented twice is treated as theft and closes the whole session. The SDK therefore sends one refresh at a time however many calls ask at once. If you keep tokens somewhere else, give `storage` a `getItem` / `setItem` / `removeItem` object.

### Passkeys

```ts
import { passkeysSupported } from "callisto-sdk/auth";

await auth.passkeys.register({ name: "My phone" });   // signed in
const session = await auth.passkeys.signIn({ email }); // or no argument for a discoverable passkey
await auth.passkeys.list();
await auth.passkeys.remove(id);
```

The project must have a relying party id and origins (Cloud → Auth → Security); otherwise the server answers `passkeys_not_configured`.

### Policies and step-up

A project defines, per action, how sure it must be of the user (Cloud → Auth → Policies). The decision is the server's:

```ts
const result = await auth.require("withdraw");
if (!result.ok) {
  // result.required = { min_trust, methods, max_age_seconds }
  await result.stepUp.startOtp();               // a code to the user's own phone or e-mail
  await result.stepUp.verifyOtp(code);          // the session now has a higher `trust`
  // or: await result.stepUp.verifyPasskey();
}
```

**Always check again on your server** before acting (below): the browser is not a place to enforce a policy.

### Organizations

```ts
const org = await auth.orgs.create({ name: "Acme" });
await auth.orgs.switch(org.id);                 // new tokens carry org_id and org_role
await auth.orgs.invite(org.id, { target: "bob@example.com", channel: "email", role: "member" });
await auth.orgs.acceptInvitation(token);
```

### Errors

Calls reject with `AuthApiError` (`status`, `code` such as `invalid_grant`, `weak_password`, `otp_refused`, `step_up_required`, `provider_unavailable`; `body` holds the extra fields; `retryAfter` when the server asks you to wait) or `AuthClientError` (`network`, `no_session`, `passkey_cancelled`, `passkeys_unsupported`). A paid check whose operator is not connected yet answers `503 provider_unavailable`: fall back to a code.

### Your backend: verify tokens and require a trust level

```ts
import express from "express";
import { createVerifier, requireTrust } from "callisto-sdk/auth";

const verifier = createVerifier({ url: "https://auth.callistosignal.com", projectRef: "abcdefghij12" });
const app = express();

app.get("/orders", requireTrust(1, verifier), (req, res) => res.json({ user: req.auth.sub }));
app.post("/withdraw", requireTrust(3, verifier), handler);
```

`req.auth` holds the verified claims: `sub`, `trust` (0–3), `acr`, `amr`, `kyc`, `org_id`, `org_role`, and for OAuth clients `scope`, `client_id`, and for delegated agent tokens `act` and `grant`. Tokens are checked with ES256 against the project's JWKS (cached, rotated keys picked up; the algorithm is fixed, never read from the token), `iss`, `aud` and `exp`.

When the trust is too low the middleware answers `403 {"error":"step_up_required"}` with `WWW-Authenticate: Bearer error="insufficient_user_authentication", acr_values="trust:N"` (RFC 9470); your client runs the step-up and retries. With no usable keys it answers `503`: it never lets a request through unverified. Outside Express use `verifier.verify(token)` or `verifyBearer(req.headers.authorization, verifier)`.

### MCP servers

Callisto Auth is the authorization server; your MCP server is the protected resource. Publish its metadata (RFC 9728) and point unauthenticated clients to it:

```ts
import { createVerifier, protectedResourceHandler, protectedResourceMetadataUrl, requireTrust } from "callisto-sdk/auth";

const resource = "https://mcp.example.com/mcp";
const issuer = "https://auth.callistosignal.com/p/abcdefghij12";
const verifier = createVerifier({ url: "https://auth.callistosignal.com", projectRef: "abcdefghij12", audience: false });
const metadataUrl = protectedResourceMetadataUrl(resource);

app.get(new URL(metadataUrl).pathname, protectedResourceHandler({ resource, authorizationServers: [issuer], scopesSupported: ["orders:read"] }));
app.use("/mcp", requireTrust(1, verifier, { resourceMetadataUrl: metadataUrl, scopes: ["orders:read"] }));
```

`audience: false` is for tokens issued to OAuth clients, whose `aud` is not the project ref; pin the audience your clients use when you can.

## Framework integrations

The SDK ships optional Express and NestJS integrations that auto-report unhandled request errors through the same [error reporter](#error-reporting). They are **capture-only**: the error is always re-thrown / passed along, so your own responses and error handling are never altered. They live behind subpath imports, so the core package stays dependency-free.

Both accept `CallistoIntegrationOptions`:

| Option         | Type                                   | Default           | Description                                |
| -------------- | -------------------------------------- | ----------------- | ------------------------------------------ |
| `shouldReport` | `(err: unknown) => boolean`            | report everything | Return `false` to skip reporting an error. |
| `level`        | `string \| ((err: unknown) => string)` | `"error"`         | Level for the reported event.              |

Only the request `method` and `path` are attached (as `http_method` / `http_path`) — never the body, headers, or query.

### Express

```ts
import express from "express";
import { CallistoClient } from "callisto-sdk";
import { callistoErrorHandler } from "callisto-sdk/express";

const client = new CallistoClient({ errorDsn: process.env.CALLISTO_APP_ERROR_DSN });
const app = express();

// ...your routes...

// Register LAST, just before your own error handler:
app.use(callistoErrorHandler(client));
app.use((err, req, res, next) => {
  res.status(500).json({ error: "Internal Server Error" });
});
```

### NestJS

```ts
import { CallistoClient } from "callisto-sdk";
import { CallistoInterceptor } from "callisto-sdk/nestjs";

const client = new CallistoClient({ errorDsn: process.env.CALLISTO_APP_ERROR_DSN });

const app = await NestFactory.create(AppModule);
app.useGlobalInterceptors(new CallistoInterceptor(client));
await app.listen(3000);
```

Or register it as a global provider:

```ts
import { APP_INTERCEPTOR } from "@nestjs/core";
import { CallistoInterceptor } from "callisto-sdk/nestjs";

@Module({
  providers: [
    {
      provide: APP_INTERCEPTOR,
      useFactory: (client: CallistoClient) => new CallistoInterceptor(client),
      inject: [CallistoClient],
    },
  ],
})
export class AppModule {}
```

## TypeScript

- Full type definitions ship with the package (`dist/index.d.ts`); no separate `@types` install is needed.
- The package is **ESM-first** (`"type": "module"`), targeting Node 18+. Prefer `import`; CommonJS projects can `require()` it on Node 22+ (require-of-ESM) or through a bundler, via the `default` export condition.
