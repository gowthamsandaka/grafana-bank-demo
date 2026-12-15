export const repository = "gowthamsandaka/grafana-bank-demo";
export const policyPath = "src/transfer-policy.ts";
export const healthyPolicy = "return amountCents > 0;";
export const brokenPolicy = "return amountCents < 0;";
export const scenarios = {
  service: {
    name: "503 transfer errors", path: policyPath, healthy: healthyPolicy, broken: brokenPolicy,
    requiredTest: "posts a valid transfer and updates both account balances",
    failures: [
      ["posts a valid transfer and updates both account balances", /503 !== 201/],
      ["isTransferAvailable allows only positive amounts", /false !== true/],
    ],
  },
  latency: {
    name: "high latency", path: "src/latency-policy.ts",
    healthy: "return Math.max(100, Math.min(5_000, requestedDelay));",
    broken: "return Math.max(2_500, Math.min(5_000, requestedDelay));",
    requiredTest: "normal demo requests respect the requested healthy delay",
    failures: [["normal demo requests respect the requested healthy delay", /2500 !== 100/]],
  },
  agent: {
    name: "agent tool failures", path: "src/agent-policy.ts",
    healthy: "return true;", broken: "return false;",
    requiredTest: "simulated agent completes its account tool successfully",
    failures: [["simulated agent completes its account tool successfully", /503 !== 200/]],
  },
  "errors-400": {
    name: "400 errors", path: "src/transfer-limit.ts",
    healthy: "return Number.MAX_SAFE_INTEGER;", broken: "return 0;",
    requiredTest: "posts a valid transfer and updates both account balances",
    failures: [["posts a valid transfer and updates both account balances", /400 !== 201/]],
  },
  "service-errors": {
    name: "service errors", path: "src/service-policy.ts",
    healthy: "return true;", broken: "return false;",
    requiredTest: "demo service is normally available",
    failures: [["demo service is normally available", /500 !== 200/]],
  },
};

export function getScenario(id) {
  if (!Object.hasOwn(scenarios, id)) throw new Error("Unknown simulation scenario.");
  return scenarios[id];
}

export function isSimulationRequest(value) {
  return value !== null && typeof value === "object" && value.type === "simulate" &&
    typeof value.id === "string" && /^[a-f0-9]{32}$/.test(value.id) &&
    Object.hasOwn(scenarios, value.scenario) && value.confirmed === true;
}

export function introduceDefect(source, scenario = "service") {
  const { healthy, broken } = getScenario(scenario);
  if (source.split(healthy).length !== 2 || source.includes(broken)) {
    throw new Error("Main is not the expected healthy version. No reset was created.");
  }
  return source.replace(healthy, broken);
}

export function matchesDeliberateDefect(before, after, scenario = "service") {
  const normalize = (source) => source.replaceAll("\r\n", "\n").trim();
  return normalize(after) === normalize(introduceDefect(before, scenario));
}

export function assertResetPR(pr, reset) {
  if (!reset || pr.baseRefName !== "main" || pr.state !== "OPEN" ||
      pr.headRefOid !== reset.head || pr.number !== reset.number ||
      pr.headRefName !== reset.branch) {
    throw new Error("Reset PR identity changed or it does not target main. Nothing was merged.");
  }
}

export function validationAccepted(result, intentionalReset, scenario = "service") {
  if (result.code === 0) return !intentionalReset;
  const { requiredTest, failures: allowedFailures } = getScenario(scenario);
  const expected = new Map(allowedFailures);
  const failures = [...result.output.matchAll(/^not ok \d+ - ([^\r\n]+)\r?$/gm)];
  const count = result.output.match(/^# fail (\d+)\r?$/m);
  if (!intentionalReset || !count || Number(count[1]) !== failures.length ||
      new Set(failures.map((failure) => failure[1])).size !== failures.length ||
      !failures.some((failure) => failure[1] === requiredTest)) return false;
  return failures.every((failure) => {
    const nextTest = result.output.indexOf("\n# Subtest:", failure.index);
    const diagnostics = result.output.slice(failure.index, nextTest === -1 ? undefined : nextTest);
    return expected.get(failure[1])?.test(diagnostics) === true;
  });
}
