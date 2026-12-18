// k6 run -e BASE=https://xxxx.execute-api.eu-central-1.amazonaws.com k6/load.js
// k6 run -e BASE=... -e PROFILE=spike k6/load.js   (goes past the 25 rps throttle on purpose)
import http from "k6/http";
import { check } from "k6";

const BASE = __ENV.BASE;
const PROFILE = __ENV.PROFILE || "load";

const profiles = {
  // Smoke: does it work at all?
  smoke: { executor: "constant-vus", vus: 1, duration: "30s" },
  // Load: steady expected traffic, open model (arrival rate does not drop when the API slows down).
  load: {
    executor: "ramping-arrival-rate",
    startRate: 2, timeUnit: "1s", preAllocatedVUs: 20, maxVUs: 50,
    stages: [
      { target: 10, duration: "30s" },
      { target: 10, duration: "1m" },
      { target: 0, duration: "15s" },
    ],
  },
  // Spike: above the API Gateway limit (25 rps, burst 50) -> expect 429s.
  spike: {
    executor: "ramping-arrival-rate",
    startRate: 5, timeUnit: "1s", preAllocatedVUs: 50, maxVUs: 150,
    stages: [
      { target: 80, duration: "10s" },
      { target: 80, duration: "20s" },
      { target: 0, duration: "10s" },
    ],
  },
};

export const options = {
  scenarios: { orders: profiles[PROFILE] },
  thresholds:
    PROFILE === "spike"
      ? { "http_req_duration{expected_response:true}": ["p(95)<1000"] } // during a spike we only care that served requests stay fast
      : {
          http_req_failed: ["rate<0.01"],
          "http_req_duration{name:createOrder}": ["p(95)<500", "p(99)<1500"],
          checks: ["rate>0.99"],
        },
};

export function setup() {
  if (!BASE) throw new Error("Pass the API URL: -e BASE=https://...");
}

export default function () {
  const res = http.post(`${BASE}/orders`, JSON.stringify({ sku: "K6", qty: 1 }), {
    headers: { "Content-Type": "application/json" },
    tags: { name: "createOrder" },
  });
  check(res, {
    "202 accepted": (r) => r.status === 202,
    "has orderId": (r) => r.status !== 202 || !!r.json("orderId"),
  });
  if (PROFILE === "spike") check(res, { "throttled is 429, never 5xx": (r) => r.status < 500 });
}
