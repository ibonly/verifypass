"use strict";
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { awsConfig, origin } = require("./config.cjs");
const { parameterTarget, validateRuntimeParameter } = require("./runtime-parameter.cjs");

async function main() {
  const config = awsConfig();
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const step = (name, fn) => {
    console.log(`\n==> ${name}`);
    try {
      const result = fn();
      if (result && typeof result.then === "function") {
        return result.catch(error => {
          error.deployStep = name;
          throw error;
        });
      }
      return result;
    } catch (error) {
      error.deployStep = name;
      throw error;
    }
  };
  const { secrets } = step(`Validate runtime parameter ${parameterTarget(config)}`, () => validateRuntimeParameter());
  const env = { ...process.env, ...secrets, NODE_ENV: "production", VP_PROVIDER: "onnx", PROVIDER_MODEL_VERSION: config.modelVersion };
  const backend = path.resolve(__dirname, "../backend");
  const run = (command, args, options = {}) => execFileSync(command, args, { stdio: "inherit", ...options });
  const awsJson = (args, options = {}) => JSON.parse(execFileSync("aws", [...args, "--output", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options }));
  const smokeError = (message, details) => {
    const error = new Error(message);
    error.details = details;
    throw error;
  };
  const stackEvents = () => {
    try {
      return awsJson(["cloudformation", "describe-stack-events", "--stack-name", config.stack]).StackEvents || [];
    } catch {
      return [];
    }
  };
  const printRecentStackEvents = (seen = new Set(), { limit = 8 } = {}) => {
    for (const event of stackEvents().slice(0, limit).reverse()) {
      const id = event.EventId || `${event.LogicalResourceId}:${event.Timestamp}`;
      if (seen.has(id)) continue;
      seen.add(id);
      console.log(`[CloudFormation] ${event.Timestamp} ${event.LogicalResourceId} ${event.ResourceStatus}${event.ResourceStatusReason ? ` - ${event.ResourceStatusReason}` : ""}`);
    }
    return seen;
  };
  // Prints the *_FAILED reasons for the main stack AND any SAM companion
  // (ECR repository) stack, including stacks that already rolled back.
  const printFailureReasons = () => {
    let summaries = [];
    try {
      summaries = awsJson(["cloudformation", "list-stacks"]).StackSummaries || [];
    } catch (error) {
      console.error(`Could not list stacks: ${error.message}`);
      return;
    }
    const related = summaries
      .filter(s => s.StackName === config.stack || s.StackName.startsWith(`${config.stack}-`))
      .sort((a, b) => new Date(b.CreationTime) - new Date(a.CreationTime))
      .slice(0, 4);
    if (!related.length) console.error(`No CloudFormation stacks named ${config.stack}* found in ${config.region}.`);
    for (const s of related) {
      console.error(`\n[CloudFormation] ${s.StackName} (${s.StackStatus})${s.StackStatusReason ? ` - ${s.StackStatusReason}` : ""}`);
      try {
        const events = awsJson(["cloudformation", "describe-stack-events", "--stack-name", s.StackId]).StackEvents || [];
        for (const e of events.reverse()) {
          if (e.ResourceStatusReason && !e.ResourceStatusReason.includes("Resource creation cancelled")) {
            console.error(`  ${e.LogicalResourceId} [${e.ResourceStatus}] - ${e.ResourceStatusReason}`);
          }
        }
      } catch (error) {
        console.error(`  Could not read stack events: ${error.message}`);
      }
      try {
        const opEvents = awsJson(["cloudformation", "describe-events", "--stack-name", s.StackId]).OperationEvents || [];
        for (const e of opEvents) {
          const detail = e.ValidationStatusReason || e.ResourceStatusReason || e.HookStatusReason;
          if (detail && !detail.includes("Resource creation cancelled")) {
            console.error(`  [${e.EventType || "EVENT"}] ${e.LogicalResourceId || s.StackName} [${e.ResourceStatus || e.ValidationStatus || ""}] - ${detail}${e.ValidationPath ? ` (Path: ${e.ValidationPath})` : ""}`);
          }
        }
      } catch (_) {
        // describe-events may not be supported or applicable
      }
    }
  };
  const ensureEcrRepository = repoName => {
    try {
      const res = awsJson(["ecr", "describe-repositories", "--repository-names", repoName]);
      return res.repositories[0].repositoryUri;
    } catch (err) {
      if (err.message && err.message.includes("RepositoryNotFoundException")) {
        console.log(`Creating ECR repository ${repoName}...`);
        try {
          const res = awsJson(["ecr", "create-repository", "--repository-name", repoName, "--image-tag-mutability", "MUTABLE"]);
          return res.repository.repositoryUri;
        } catch (createErr) {
          if (createErr.message && createErr.message.includes("RepositoryAlreadyExistsException")) {
            const retryRes = awsJson(["ecr", "describe-repositories", "--repository-names", repoName]);
            return retryRes.repositories[0].repositoryUri;
          }
          throw createErr;
        }
      }
      throw err;
    }
  };
  const resolveEcrRepositories = () => {
    let allRepos = [];
    try {
      allRepos = awsJson(["ecr", "describe-repositories"]).repositories || [];
    } catch {
      allRepos = [];
    }
    const findOrCreate = suffix => {
      const match = allRepos.find(r => {
        const name = r.repositoryName.toLowerCase();
        return name.includes(config.stack.toLowerCase()) && name.includes(suffix.toLowerCase());
      });
      if (match) {
        console.log(`Found existing ECR repository for ${suffix}: ${match.repositoryName} (${match.repositoryUri})`);
        return match.repositoryUri;
      }
      const defaultName = `${config.stack}-${suffix}`.toLowerCase();
      return ensureEcrRepository(defaultName);
    };
    const workerRepoUri = findOrCreate("worker");
    const apiRepoUri = findOrCreate("api");
    return { workerRepoUri, apiRepoUri };
  };
  const waitForStack = async () => {
    const complete = new Set(["CREATE_COMPLETE", "UPDATE_COMPLETE"]);
    const failed = /(?:FAILED|ROLLBACK|DELETE_COMPLETE)$/;
    const seen = printRecentStackEvents(new Set());
    const deadline = Date.now() + 35 * 60 * 1000;
    while (Date.now() < deadline) {
      const stack = awsJson(["cloudformation", "describe-stacks", "--stack-name", config.stack]).Stacks[0];
      printRecentStackEvents(seen, { limit: 12 });
      if (complete.has(stack.StackStatus)) return stack;
      if (failed.test(stack.StackStatus)) throw new Error(`CloudFormation stack ${config.stack} ended in ${stack.StackStatus}${stack.StackStatusReason ? `: ${stack.StackStatusReason}` : ""}`);
      console.log(`Waiting for CloudFormation stack ${config.stack}: ${stack.StackStatus}`);
      await sleep(30000);
    }
    throw new Error(`Timed out waiting for CloudFormation stack ${config.stack} to complete`);
  };
  const recoverSamChangeSet = async () => {
    let list = [];
    try {
      list = awsJson(["cloudformation", "list-change-sets", "--stack-name", config.stack]).Summaries || [];
    } catch (err) {
      console.error(`Could not list change sets for stack ${config.stack}:`, err.message);
      throw new Error(`SAM deploy failed for stack ${config.stack}. Please check the CloudFormation events above.`);
    }
    const latest = list.sort((a, b) => new Date(b.CreationTime) - new Date(a.CreationTime))[0];
    if (!latest) throw new Error(`SAM deploy failed and no CloudFormation change set was found for stack ${config.stack}`);
    console.log(`Newest change set: ${latest.ChangeSetName} (${latest.Status}/${latest.ExecutionStatus})`);
    const deadline = Date.now() + 25 * 60 * 1000;
    let changeSet = null;
    while (Date.now() < deadline) {
      changeSet = awsJson(["cloudformation", "describe-change-set", "--stack-name", config.stack, "--change-set-name", latest.ChangeSetName]);
      if (changeSet.Status === "CREATE_COMPLETE") break;
      if (changeSet.Status === "FAILED") {
        if (/didn't contain changes|No updates are to be performed/i.test(changeSet.StatusReason || "")) {
          console.log(`Change set contains no changes: ${changeSet.StatusReason}`);
          return;
        }
        throw new Error(`Change set ${latest.ChangeSetName} failed: ${changeSet.StatusReason || "unknown reason"}`);
      }
      console.log(`Waiting for change set ${latest.ChangeSetName}: ${changeSet.Status}${changeSet.StatusReason ? ` - ${changeSet.StatusReason}` : ""}`);
      await sleep(30000);
    }
    if (!changeSet || changeSet.Status !== "CREATE_COMPLETE") throw new Error(`Timed out waiting for change set ${latest.ChangeSetName} to finish creating`);
    if (changeSet.ExecutionStatus !== "AVAILABLE") throw new Error(`Change set ${latest.ChangeSetName} is ${changeSet.ExecutionStatus}, not executable`);
    console.log(`Executing recovered change set ${latest.ChangeSetName}`);
    execFileSync("aws", ["cloudformation", "execute-change-set", "--stack-name", config.stack, "--change-set-name", latest.ChangeSetName], { stdio: "inherit" });
    await waitForStack();
  };
  step("Validate SAM template", () => run("sam", ["validate", "--lint", "-t", "backend/template.yaml"]));
  step("Synchronize MongoDB schema", () => run(path.join(backend, "node_modules/.bin/prisma"), ["db", "push", "--schema", "prisma/schema.prisma", "--skip-generate"], { cwd: backend, env }));
  step("Check liveness release receipts", () => run(process.execPath, ["scripts/check-liveness-release.js"], { cwd: backend, env }));
  step("Build SAM application", () => run("sam", ["build", "--no-use-container", "-t", "backend/template.yaml"]));
  let apiPublicUrl = config.API_PUBLIC_URL;
  if (!apiPublicUrl) {
    try {
      const existing = JSON.parse(step("Detect existing API URL from CloudFormation", () => execFileSync("aws", ["cloudformation", "describe-stacks", "--stack-name", config.stack, "--output", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }))).Stacks[0];
      const existingOutputs = Object.fromEntries((existing.Outputs || []).map(o => [o.OutputKey, o.OutputValue]));
      if (existingOutputs.ApiUrl) apiPublicUrl = origin(existingOutputs.ApiUrl, "ApiUrl");
    } catch {
      apiPublicUrl = `https://${config.stack}.lambda-url.${config.region}.on.aws`;
    }
  }
  const parameters = {
    DatabaseUrl: secrets.DATABASE_URL,
    SdkTokenSecret: secrets.SDK_TOKEN_SECRET,
    AuthTokenSecret: secrets.AUTH_TOKEN_SECRET,
    EvidenceEncryptionKey: secrets.EVIDENCE_ENCRYPTION_KEY,
    LivenessValidationReceipts: secrets.LIVENESS_VALIDATION_RECEIPTS,
    EmailApiKey: secrets.EMAIL_API_KEY,
    // Always passed: an omitted parameter keeps its previous value, so removing the key would not stop the logs.
    NewRelicLicenseKey: secrets.NEW_RELIC_LICENSE_KEY || "",
    NewRelicRegion: secrets.NEW_RELIC_REGION || "us",
    BuildCommit: config.commit,
    CorsOrigins: config.cors.join(","),
    ApiPublicUrl: apiPublicUrl,
    HostedBaseUrl: config.HOSTED_BASE_URL,
    DashboardUrl: config.DASHBOARD_URL,
    EmailApiUrl: config.EMAIL_API_URL,
    ProviderModelVersion: config.modelVersion,
    ApiReservedConcurrency: config.apiReservedConcurrency,
    ChallengeRequireIdentity: String(secrets.CHALLENGE_REQUIRE_IDENTITY ?? process.env.CHALLENGE_REQUIRE_IDENTITY ?? "false"),
    LivenessEnforceReleaseValidation: String(secrets.LIVENESS_ENFORCE_RELEASE_VALIDATION ?? process.env.LIVENESS_ENFORCE_RELEASE_VALIDATION ?? "false")
  };
  await step("Deploy SAM stack", async () => {
    try {
      const allStacks = awsJson(["cloudformation", "describe-stacks"]).Stacks || [];
      for (const s of allStacks) {
        const isTarget = s.StackName === config.stack || (s.StackName.startsWith(`${config.stack}-`) && s.StackName.endsWith("-CompanionStack"));
        if (isTarget && (s.StackStatus === "ROLLBACK_COMPLETE" || s.StackStatus.endsWith("_FAILED"))) {
          console.log(`Stack ${s.StackName} is in ${s.StackStatus} from a prior failed operation. Deleting dead stack before redeployment...`);
          execFileSync("aws", ["cloudformation", "delete-stack", "--stack-name", s.StackName]);
          execFileSync("aws", ["cloudformation", "wait", "stack-delete-complete", "--stack-name", s.StackName], { stdio: "inherit" });
        }
      }
    } catch (_) {
      // Normal if no stacks exist yet
    }

    const { workerRepoUri, apiRepoUri } = resolveEcrRepositories();
    console.log(`Using ECR repositories:\n  WorkerFunction: ${workerRepoUri}\n  ApiFunction: ${apiRepoUri}`);

    try {
      run("sam", [
        "deploy",
        "--stack-name", config.stack,
        "--resolve-s3",
        "--image-repositories", `WorkerFunction=${workerRepoUri}`,
        "--image-repositories", `ApiFunction=${apiRepoUri}`,
        "--no-confirm-changeset",
        "--no-fail-on-empty-changeset",
        "--capabilities", "CAPABILITY_IAM", "CAPABILITY_NAMED_IAM", "CAPABILITY_AUTO_EXPAND",
        "--parameter-overrides",
        ...Object.entries(parameters).map(([name, value]) => `${name}="${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`)
      ]);
    } catch (err) {
      console.error("SAM deploy failed. CloudFormation failure reasons:");
      printFailureReasons();
      let stackExists = false;
      try {
        awsJson(["cloudformation", "describe-stacks", "--stack-name", config.stack]);
        stackExists = true;
      } catch (_) {}
      if (stackExists) {
        await recoverSamChangeSet();
      } else {
        throw new Error(`SAM deploy failed before stack ${config.stack} could be created. Review the CloudFormation failure reasons above.`);
      }
    }
  });
  const stack = JSON.parse(step("Read deployed stack outputs", () => execFileSync("aws", ["cloudformation", "describe-stacks", "--stack-name", config.stack, "--output", "json"], { encoding: "utf8" }))).Stacks[0];
  const outputs = Object.fromEntries((stack.Outputs || []).map(output => [output.OutputKey, output.OutputValue]));
  console.log(`\n============================================================`);
  console.log(`🚀 Verix Lambda Function URL: ${outputs.ApiUrl}`);
  if (config.API_PUBLIC_URL) console.log(`🌐 Configured Public API Origin: ${config.API_PUBLIC_URL}`);
  console.log(`============================================================\n`);
  if (process.env.GITHUB_ACTIONS) {
    console.log(`::notice title=Verix API URL::Deployed Lambda Function URL: ${outputs.ApiUrl}`);
  }
  await step("Run AWS smoke checks", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "verix-smoke-"));
    try {
      const file = path.join(directory, "worker.json");
      const invocation = JSON.parse(step("Smoke check worker release identity", () => execFileSync("aws", ["lambda", "invoke", "--function-name", outputs.WorkerFunctionArn, "--cli-binary-format", "raw-in-base64-out", "--payload", '{"type":"health"}', "--log-type", "Tail", file], { encoding: "utf8" })));
      let worker;
      try {
        worker = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch (error) {
        smokeError("Worker health response was not valid JSON", { parseError: error.message });
      }
      if (invocation.FunctionError || worker.release?.commit !== config.commit || !worker.ok) {
        smokeError("Deployed worker readiness or release identity failed", {
          functionError: invocation.FunctionError || null,
          statusCode: invocation.StatusCode,
          workerOk: worker.ok === true,
          expectedCommit: config.commit,
          actualCommit: worker.release?.commit || null,
          errorType: worker.errorType || null,
          errorMessage: worker.errorMessage || null,
          logTail: invocation.LogResult ? Buffer.from(invocation.LogResult, "base64").toString("utf8").slice(-4000) : null
        });
      }
      const testUrl = origin(outputs.ApiUrl, "ApiUrl");
      const response = await step("Smoke check public API health", () => fetch(testUrl + "/v1/health", { redirect: "error", signal: AbortSignal.timeout(20000) }));
      const health = await response.json();
      if (!response.ok || health.release?.commit !== config.commit) throw new Error("Public API is not serving the expected release");
      const activeCors = config.cors.filter(c => !c.endsWith(".invalid"));
      for (const corsOrigin of activeCors) {
        const preflight = await step(`Smoke check CORS preflight for ${corsOrigin}`, () => fetch(testUrl + "/v1/verification-sessions", { method: "OPTIONS", headers: { Origin: corsOrigin, "Access-Control-Request-Method": "POST" }, redirect: "error", signal: AbortSignal.timeout(15000) }));
        if (!preflight.ok || preflight.headers.get("access-control-allow-origin") !== corsOrigin) throw new Error("Production CORS smoke check failed");
      }
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });
  console.log("AWS release, database, worker and CORS smoke checks passed");
}

main().catch(error => {
  if (error.deployStep) console.error(`AWS release failed during: ${error.deployStep}`);
  if (error.message) console.error(error.message);
  if (error.details) console.error(JSON.stringify(error.details, null, 2));
  console.error("AWS release failed. Review the failed step; cPanel promotion is blocked. No secret values are logged here.");
  process.exitCode = 1;
});
