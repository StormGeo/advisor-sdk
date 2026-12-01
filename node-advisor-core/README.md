# Node SDK

Advisor Software Development Kit for nodeJS.

## Contents
- [Node SDK](#node-sdk)
  - [How to get your token](https://www.climatempoconsultoria.com.br/contato/)
  - [Contents](#contents)
  - [Installation](#installation)
  - [Routes](#routes)
    - [Examples](#examples)
      - [Chart:](#chart)
      - [Climatology:](#climatology)
      - [Current Weather:](#current-weather)
      - [Forecast:](#forecast)
      - [Monitoring:](#monitoring)
      - [Real-time monitoring alerts:](#real-time-monitoring-alerts)
      - [Observed:](#observed)
      - [Stations:](#stations)
      - [Storage:](#storage)
      - [Plan Information:](#plan-information)
      - [Schema/Parameter:](#schemaparameter)
      - [Static Map:](#static-map)
      - [Tms (Tiles Map Server):](#tms-tiles-map-server)
      - [Pmtiles:](#pmtiles)
  - [Headers Configuration](#headers-configuration)
  - [Response Format](#response-format)
  - [Payload Types](#payload-types)
    - [WeatherPayload](#weatherpayload)
    - [StationPayload](#stationpayload)
    - [StationsLastDataPayload](#stationslastdatapayload)
    - [ClimatologyPayload](#climatologypayload)
    - [CurrentWeatherPayload](#currentweatherpayload)
    - [RadiusPayload](#radiuspayload)
    - [GeometryPayload](#geometrypayload)
    - [LightningLitePayload](#lightninglitepayload)
    - [TmsPayload](#tmspayload)
    - [PmtilesPayload](#pmtilespayload)
    - [PlanInfoPayload](#planinfopayload)
    - [RequestDetailsPayload](#requestdetailspayload)
    - [PlanLocalePayload](#planlocalepayload)
    - [StorageListPayload](#storagelistpayload)
    - [StorageDownloadPayload](#storagedownloadpayload)
    - [StaticMapPayload](#staticmappayload)
---

## Installation

To install this package, use the following command:

```bash
npm i @stormgeo/advisor-core
```

Make sure you're using node v18.17 or higher.

## Routes

First you need to import the SDK on your application and instancy the `AdvisorCore` class setting up your access token and needed configurations:

```javascript
import { AdvisorCore } from '@stormgeo/advisor-core'

const advisor = new AdvisorCore({
  token: '<your-token>',
  retries: 2,
  delay: 500,
})
```

### Examples

#### Chart:
```javascript
const payload = {
  variables: ['temperature', 'precipitation'],
  localeId: 1234,
}

// requesting daily forecast chart image
let response = await advisor.chart.getForecastDaily(payload)

// requesting hourly forecast chart image
let response = await advisor.chart.getForecastHourly(payload)

// requesting daily observed chart image
let response = await advisor.chart.getObservedDaily(payload)

// requesting hourly observed chart image
let response = await advisor.chart.getObservedHourly(payload)

if (response.error) {
  console.log(response.error)
  console.log('Error trying to get data!')
} else {
  writeFileSync('test.png', response.data)
}
```


#### Climatology:
```javascript
const payload = {
  variables: ['temperature', 'precipitation'],
  localeId: 1234,
}

// requesting daily climatology data
let response = await advisor.climatology.getDaily(payload)

// requesting monthly climatology data
let response = await advisor.climatology.getMonthly(payload)


if (response.error) {
  console.log(response.error)
  console.log('Error trying to get data!')
} else {
  console.log(response.data)
}
```


#### Current Weather:
```javascript
const payload = {
  localeId: 1234,
}

let response = await advisor.currentWeather.get(payload)

if (response.error) {
  console.log(response.error)
  console.log('Error trying to get data!')
} else {
  console.log(response.data)
}
```

#### Forecast:
```javascript
const payload = {
  variables: ['temperature', 'precipitation'],
  localeId: 1234,
}

// requesting daily forecast data
let response = await advisor.forecast.getDaily(payload)

// requesting hourly forecast data
let response = await advisor.forecast.getHourly(payload)

// requesting period forecast data
let response = await advisor.forecast.getPeriod(payload)

if (response.error) {
  console.log(response.error)
  console.log('Error trying to get data!')
} else {
  console.log(response.data)
}
```


#### Monitoring:
```javascript
let response = await advisor.monitoring.getAlerts()

if (response.error) {
  console.log(response.error)
  console.log('Error trying to get data!')
} else {
  console.log(response.data)
}
```

#### Real-time monitoring alerts:
```javascript
const subscription = advisor.monitoring.subscribeAlerts({
  onAlerts: ({ alerts }) => {
    // Receives each message from the stream, including the first one and messages after reconnects.
    console.log('Alerts:', alerts)
  },
  onError: (error) => {
    console.error(error.message, error.status, error.retryable)
  },
  onStateChange: (state) => {
    console.log('Alert stream:', state)
  },
})

// Close the connection when the application no longer needs updates.
// subscription.close()
// await subscription.closed
```

`subscribeAlerts()` opens `GET /v1/monitoring/alerts/real-time` and sends the SDK token in the `x-advisor-token` header.
The token's plan needs access to the `alertsRealTime` resource.

`onAlerts` receives every SSE message in the same shape: a `connectionId` identifying the open connection and an
`alerts` array whose items contain `alertId`, `status`, `text`, `dateBegin`, `dateEnd`, and `location` (`id`, `name`,
`latitude`, and `longitude`). The first message and messages after reconnects use the same callback and payload shape.
Additional fields are preserved.

The `onAlerts` and `onError` callbacks may return a promise. While the subscription is open, alert callbacks finish in
message order before the next message is processed. The stream state is `connecting`, `connected`, `reconnecting`, or
`closed`. `connected` means the first alerts callback has completed. A callback can call `close()` and await `closed`.
Callbacks already in progress may continue after the subscription releases its resources.

The SDK retries network failures, HTTP 408, HTTP 429, and HTTP 5xx responses up to five times by default, using exponential
backoff from one second to 30 seconds with jitter. Authentication and other client errors are terminal. Configure
`reconnect.maxRetries`, `reconnect.initialDelayMs`, `reconnect.maxDelayMs`, `reconnect.jitter`, and
`reconnect.stableConnectionMs` to change that policy. `connectTimeoutMs` limits the wait for response headers and gives
HTTP error bodies a separate deadline of the same duration. If an error body times out, the SDK reports the HTTP status
and applies the usual retry policy. `heartbeatTimeoutMs` controls how long the stream can remain without data or a
heartbeat. The SDK honors `Retry-After` for HTTP 429 responses. An `AbortSignal` can also close the subscription.

Every reconnect opens a new API request and consumes the applicable request quota. Alerts published while disconnected
are not replayed by the API.


#### Observed:
```javascript
const payload = {
  localeId: 1234,
}

// requesting daily observed data
let response = await advisor.observed.getDaily(payload)

// requesting hourly observed data
let response = await advisor.observed.getHourly(payload)

// requesting period observed data
let response = await advisor.observed.getPeriod(payload)

const stationPayload = {
  stationId: "ABC123abc321CBA",
}

// requesting station observed data
let response = await advisor.observed.getStationData(stationPayload)

const radiusPayload = {
  localeId: 1234,
  startDate: '2025-07-01 00:00:00',
  endDate: '2025-07-05 23:59:59',
  radius: 100,
}

// requesting fire-focus observed data
let response = await advisor.observed.getFireFocus(radiusPayload)

// requesting lightning observed data
let response = await advisor.observed.getLightning(radiusPayload)

const lightningDetailsPayload = {
  latitude: -22.90,
  longitude: -43.20,
  startDate: '2025-07-01 00:00:00',
  endDate: '2025-07-05 23:59:59',
  radius: 100,
}

// requesting lightning observed details data
let response = await advisor.observed.getLightningDetails(lightningDetailsPayload)

const geometryPayload = {
  geometry: "{\"type\": \"MultiPoint\", \"coordinates\": [[-41.88, -22.74]]}",
  radius: 10000
}

// requesting fire-focus observed data by geometry
let response = await advisor.observed.getFireFocusByGeometry(geometryPayload)

// requesting lightning observed data by geometry
let response = await advisor.observed.getLightningByGeometry(geometryPayload)

const lightningLitePayload = {
  geometry: "{\"type\": \"Polygon\", \"coordinates\": [[[-41.90, -22.80], [-41.80, -22.80], [-41.80, -22.70], [-41.90, -22.70], [-41.90, -22.80]]]}",
  startDate: '2025-07-01 00:00:00',
  endDate: '2025-07-05 23:59:59',
  radius: 100,
  page: 1,
  pageSize: 50,
}

// requesting lightning lite observed data by geometry
let response = await advisor.observed.getLightningLite(lightningLitePayload)

if (response.error) {
  console.log(response.error)
  console.log('Error trying to get data!')
} else {
  console.log(response.data)
}
```

#### Stations:
```javascript
const payload = {
  stationIds: ['ABC123abc321CBA', 'XYZ789xyz987ZYX'], // optional
  variables: ['temperature', 'humidity'], // optional
}

// requesting last observed data for multiple stations
let response = await advisor.stations.getLastData(payload)

if (response.error) {
  console.log(response.error)
  console.log('Error trying to get data!')
} else {
  console.log(response.data)
}
```

#### Storage:
```javascript
  const payload = {
    page: 1,
    pageSize: 2,
    fileTypes: ['pdf', 'csv'],
  }

  // Requesting the files list
  let response = await advisor.storage.listFiles(payload)

  if (response.error) {
    console.log(response.error)
    console.log('Error trying to list files!')
  } else {
    console.log(response.data)
  }
```

```javascript
  const fileName = 'Example.pdf'
  const payload = {
    fileName,
    accessKey: 'a1b2c3d4-0010',
  }

  // Download de file as a Buffer
  let response = await advisor.storage.downloadFile(payload)

  if (response.data) {
    writeFileSync(fileName, response.data)
  } else {
    console.log(response.error)
    console.log('Error trying to get data!')
  }
  
  // Downloading the file by stream
  let response = await advisor.storage.downloadFileByStream(payload)
  
  if (!response.error && response.data) {
    response.data.pipe(createWriteStream(fileName))
  } else {
    console.log(response.error)
    console.log('Error trying to get data!')
  }
```

#### Plan Information:
```javascript
  // Requesting plan information
  const planInfoResponse = await advisor.plan.getInfo({ timezone: -3 })

  if (planInfoResponse.error) {
    console.log(planInfoResponse.error)
    console.log('Error trying to get plan information!')
  } else {
    console.log(planInfoResponse.data)
  }

  // Requesting locale details from plan
  const localePayload = {
    localeId: 1234,
    // You can also set Latitude/Longitude or StationId instead of LocaleId
  }
  const localeResponse = await advisor.plan.getLocale(localePayload)

  if (localeResponse.error) {
    console.log(localeResponse.error)
    console.log('Error trying to get locale data!')
  } else {
    console.log(localeResponse.data)
  }

  const requestDetailsPayload = {
    page: 1,
    pageSize: 10,
  }
  // Requesting access history
  const requestDetailsResponse = await advisor.plan.getRequestDetails(requestDetailsPayload)

  if (requestDetailsResponse.error) {
    console.log(requestDetailsResponse.error)
    console.log('Error trying to get data!')
  } else {
    console.log(requestDetailsResponse.data)
  }
```

#### Schema/Parameter:
```javascript
// Arbitrary example on how to define a schema
const schemaPayload = {
  "identifier": "arbitraryIdentifier",
  "arbitraryField1": {
      "type": "boolean",
      "required": true,
      "length": 125,
  },
}

// Arbitrary example on how to upload data to parameters from schema 
parametersPayload = {
  "identifier": "arbitraryIdentifier",
  "arbitraryField1": true,
}

// requesting all schemas from token
let response = await advisor.schema.getDefinition()

// requesting to upload a new schema
let response = await advisor.schema.postDefinition(schemaPayload)

// requesting to upload data to parameters from schema
let response = await advisor.schema.postParameters(parametersPayload)

if (response.error) {
  console.log(response.error)
  console.log('Error trying to get data!')
} else {
  console.log(response.data)
}
```

#### Static Map:
```javascript
const payload = {
    type: 'periods',
    category: 'observed',
    variable: 'temperature',
    aggregation: 'max',
    startDate: '2025-07-01 00:00:00',
    endDate: '2025-07-05 23:59:59',
    dpi: 50,
    title: true,
    titlevariable: 'temperature',
  }

let response = await advisor.staticMap.get(payload)

if (response.error) {
  console.log(response.error)
  console.log('Error trying to get data!')
} else {
  writeFileSync('test.png', response.data)
}
```

#### Tms (Tiles Map Server):
```javascript
const payload = {
  istep: "2024-12-25 10:00:00",
  fstep: "2024-12-25 12:00:00",
  server: "a",
  mode: "forecast",
  variable: "precipitation",
  aggregation: "sum",
  x: 2,
  y: 3,
  z: 4
}

let response = await advisor.tms.get(payload)

if (response.error) {
  console.log(response.error)
  console.log('Error trying to get data!')
} else {
  writeFileSync('test.png', response.data)
}
```

#### Pmtiles:
```javascript
const payload = {
  mode: "forecast",
  model: "ct2w15_as",
  variable: "precipitation",
  aggregation: "sum",
  istep: "2026-03-02 00:00:00",
  fstep: "2026-03-02 01:00:00",
  maxZoom: 4
}

let response = await advisor.pmtiles.get(payload)

if (response.error) {
  console.log(response.error)
  console.log('Error trying to get data!')
} else {
  writeFileSync('test.pmtiles', response.data)
}
```

## Headers Configuration

You can also set headers to translate the error descriptions or to receive the response in a different format type. This functionality is only available for some routes, consult the API documentation to find out which routes have this functionality.

Available languages: 
- en-US (default)
- pt-BR
- es-ES

Available response types:
- application/json (default)
- application/xml
- text/csv

Example:

```javascript
const advisor = new AdvisorCore({
  token: 'invalid-token',
})

advisor.setHeaderAccept('application/xml')
advisor.setHeaderAcceptLanguage('es-ES')

let response = await advisor.plan.getInfo()

console.log(response.error)

// <response>
//   <error>
//     <type>UNAUTHORIZED_ACCESS</type>
//     <message>UNAUTHORIZED_REQUEST</message>
//     <description>La solicitud no está autorizada.</description>
//   </error>
// </response>
```


## Response Format

All the methods returns the same pattern:

```javascript
{
  "data": Any | null,
  "error": Any | null,
}
```

## Payload Types

### WeatherPayload

- **localeId**: string
- **stationId**: string
- **latitude**: number
- **longitude**: number
- **timezone**: number
- **variables**: string[]
- **startDate**: string
- **endDate**: string

### StationPayload

- **stationId**: string
- **layer**: string
- **timezone**: number
- **variables**: string[]
- **startDate**: string
- **endDate**: string

### StationsLastDataPayload

- **stationIds**: string[]
- **variables**: string[]

### ClimatologyPayload

- **localeId**: string
- **stationId**: string
- **latitude**: number
- **longitude**: number
- **variables**: string[]

### RequestDetailsPayload

- **page**: number
- **pageSize**: number
- **path**: string
- **status**: string
- **startDate**: string
- **endDate**: string

### PlanInfoPayload

- **timezone**: number

### PlanLocalePayload

- **localeId**: string
- **stationId**: string
- **latitude**: string
- **longitude**: string

### CurrentWeatherPayload

- **localeId**: string
- **stationId**: string
- **latitude**: number
- **longitude**: number
- **timezone**: number
- **variables**: string[]

### RadiusPayload

- **localeId**: string
- **stationId**: string
- **latitude**: number
- **longitude**: number
- **startDate**: string
- **endDate**: string
- **radius**: number

### GeometryPayload

- **startDate**: string
- **endDate**: string
- **radius**: number
- **geometry**: string

### LightningLitePayload

- **startDate**: string
- **endDate**: string
- **radius**: number
- **geometry**: string
- **page**: number
- **pageSize**: number
- **sources**: string[]

### StaticMapPayload

- **startDate**: string
- **endDate**: string
- **aggregation**: string
- **model**: string
- **lonmin**: number
- **lonmax**: number
- **latmin**: number
- **latmax**: number
- **dpi**: number
- **title**: boolean
- **titlevariable**: string
- **hours**: number
- **type**: string
- **category**: string
- **variable**: string

### TmsPayload

- **server**: string
- **mode**: string
- **variable**: string
- **aggregation**: string
- **x**: number
- **y**: number
- **z**: number
- **istep**: string
- **fstep**: string
- **timezone**: number

### PmtilesPayload

- **mode**: string
- **model**: string
- **variable**: string
- **aggregation**: string
- **istep**: string
- **fstep**: string
- **maxZoom**: number
- **timezone**: number
- **cmap**: string
- **dynamicElevation**: string
- **dynamicType**: string
- **dynamicVariable**: string

### StorageListPayload

- **page**: number
- **pageSize**: number
- **startDate**: string
- **endDate**: string
- **fileName**: string
- **fileExtension**: string
- **fileTypes**: string[]

### StorageDownloadPayload

- **fileName**: string
- **accessKey**: string
