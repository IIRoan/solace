/** Validate the rendered Solace resources and export the deployed gateway test fixture. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const ROOT = ".zeabur";
const NAMESPACE = "solace-mail";
// The shared Traefik may read Secrets only in this namespace, so it holds public routes and their certificates alone.
const PUBLIC_EDGE = "public-edge";
const PINNED_IMAGE = /^[^@\s]+@sha256:[0-9a-f]{64}$/;
const PRIVATE_IMAGES = "cgr.dev/lunary.roan.zip/";
const CLUSTER_KINDS = [
  "Node",
  "ClusterRole",
  "ClusterRoleBinding",
  "StorageClass",
  "HelmChart",
  "HelmChartConfig",
  "IngressClass",
  "ClusterIssuer",
  "ValidatingAdmissionPolicy",
  "ValidatingAdmissionPolicyBinding",
];
const STAGES = { solace: ".", "solace-stalwart-a": "solace-mail/stalwart-a", "solace-stalwart-b": "solace-mail/stalwart-b" };
const RELEASE_CONTAINERS = {
  "stalwart-a": "stalwart", "stalwart-b": "stalwart", "solace-api": "api", "solace-api-jobs": "api", notifications: "worker",
};
// Each process type runs from the same image with its own command; the release step runs `migrate` (`releases/promote.mts`).
const PROCESS_TYPES = [["solace-api", "api", "serve"], ["solace-api-jobs", "api", "jobs"], ["notifications", "worker", "run"]];

// One type serves every kind of manifest; a field a manifest lacks fails the check that reads it.
type Manifest = any;

function parse(text: string): Manifest[] {
  return [Bun.YAML.parse(text)].flat().filter(Boolean);
}

function read(path: string): Manifest[] {
  return parse(readFileSync(join(ROOT, path), "utf8"));
}

function render(flux: string, name: string, path: string): Manifest[] {
  const kustomization = {
    apiVersion: "kustomize.toolkit.fluxcd.io/v1",
    kind: "Kustomization",
    metadata: { name, namespace: "solace-gitops" },
    spec: { path, postBuild: { substituteStrategy: "Always" }, sourceRef: { kind: "GitRepository", name: "solace" } },
  };
  const directory = mkdtempSync(join(tmpdir(), "solace-zeabur-"));
  try {
    const file = join(directory, "kustomization.json");
    writeFileSync(file, JSON.stringify(kustomization));
    const args = ["build", "kustomization", name, "--namespace", "solace-gitops", "--dry-run", "--strict-substitute"];
    return parse(
      execFileSync(flux, [...args, "--path", path, "--kustomization-file", file], { encoding: "utf8", maxBuffer: 2 ** 26 }),
    );
  } finally {
    rmSync(directory, { recursive: true });
  }
}

function identity({ kind, metadata }: Manifest): string {
  return [kind, metadata.namespace, metadata.name].join("/");
}

function findResource(docs: Manifest[], kind: string, name: string, namespace = NAMESPACE): Manifest {
  const id = `${kind}/${namespace}/${name}`;
  const found = docs.find((doc) => identity(doc) === id);
  assert.ok(found, `${id} missing`);
  return found;
}

function findContainer(workload: Manifest, name: string): Manifest {
  const found = [...workload.spec.template.spec.containers, ...(workload.spec.template.spec.initContainers ?? [])].find((container: Manifest) => container.name === name);
  assert.ok(found, `${workload.metadata.name}/${name} missing`);
  return found;
}

function checkApplicationScope(): void {
  for (const path of new Bun.Glob("**/*.yaml").scanSync({ cwd: ROOT, dot: true })) {
    for (const { kind, metadata = {}, spec } of read(path)) {
      const { name, namespace } = metadata;
      assert.ok(!CLUSTER_KINDS.includes(kind), path);
      const reporterUsesBuilderSecret =
        path === "prerequisites/production-status/reporter.yaml" &&
        namespace === "builder-system" &&
        name === "solace-production-status" &&
        ["ServiceAccount", "Deployment", "NetworkPolicy"].includes(kind);
      const alias = kind === "Service" && spec?.type === "ExternalName";
      if (kind === "Service") assert.equal(spec.externalIPs, undefined, path);
      if (alias) {
        assert.equal(namespace, PUBLIC_EDGE, path);
        assert.ok(["solace-api-direct", "mail-public-direct"].includes(name), path);
        assert.equal(spec.externalName, `${name}.${NAMESPACE}.svc.cluster.local`, path);
      }
      const publicRoute = namespace === PUBLIC_EDGE && (["Ingress", "Certificate"].includes(kind) || alias);
      assert.ok([undefined, NAMESPACE, "solace-gitops"].includes(namespace) || reporterUsesBuilderSecret || publicRoute, path);
      if (kind === "Namespace") assert.equal(name, NAMESPACE, path);
      if (kind === "NetworkPolicy") {
        const { matchLabels = {}, matchExpressions = [] } = spec.podSelector;
        const operators = matchExpressions.map((rule: Manifest) => rule.operator);
        assert.ok(Object.keys(matchLabels).length > 0 || operators.includes("In") || operators.includes("Exists"), path);
      }
      const { containers = [], initContainers = [] } = spec?.template?.spec ?? {};
      for (const { image = "" } of [...containers, ...initContainers]) {
        const repository = image.split("@")[0].split("/").at(-1).split(":")[0];
        assert.ok(!["traefik", "cloudflared", "zeabur-builder"].includes(repository), path);
      }
    }
  }
}

function checkReleasePermissions(): void {
  const releases = read("prerequisites/production-releases.yaml");
  const writes = (namespace: string) => findResource(releases, "Role", "solace-release-controller", namespace).rules
    .map((rule: Manifest) => ({ ...rule, verbs: rule.verbs.filter((verb: string) => !["get", "watch"].includes(verb)) }))
    .filter((rule: Manifest) => rule.verbs.length);
  assert.deepEqual(writes(NAMESPACE), [
    { apiGroups: ["builder.zeabur.com"], resources: ["builds"], resourceNames: ["stalwart"], verbs: ["patch"] },
    { apiGroups: ["apps"], resources: ["statefulsets"], resourceNames: ["solace-web"], verbs: ["patch"] },
    { apiGroups: ["batch"], resources: ["jobs"], verbs: ["create"] },
  ]);
  assert.deepEqual(writes("solace-gitops"), [
    { apiGroups: [""], resources: ["configmaps"], resourceNames: ["solace-release-images"], verbs: ["patch"] },
  ]);
}

function check(flux: string, gatewayDir?: string): void {
  checkApplicationScope();
  checkReleasePermissions();
  const network = render(flux, "solace", join(ROOT, "prerequisites/networking"));
  const edges = findResource(network, "NetworkPolicy", "mail-live-edges").spec;
  assert.deepEqual(edges.podSelector, { matchLabels: { app: "stalwart-production" } });
  const smtp = edges.egress.find((rule: Manifest) => rule.ports?.some((port: Manifest) => port.port === 25));
  assert.deepEqual(smtp?.ports, [{ protocol: "TCP", port: 25 }]);
  assert.equal(smtp.to.length, 1);
  assert.equal(smtp.to[0].ipBlock.cidr, "0.0.0.0/0");
  for (const range of ["10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16"]) {
    assert.ok(smtp.to[0].ipBlock.except.includes(range), `SMTP must exclude ${range}`);
  }
  const prerequisites = read("prerequisites/project.yaml");
  assert.deepEqual(new Set(prerequisites.map((doc) => doc.kind)), new Set(["Namespace"]));
  const seen = new Set([...network, ...prerequisites].map(identity));
  const replicas: { fixture: Record<string, string>; image: string; drainCommand: string[]; sleepSeconds: number }[] = [];
  for (const [stage, path] of Object.entries(STAGES)) {
    const docs = render(flux, stage, join(ROOT, path));
    for (const doc of docs) {
      assert.ok(!seen.has(identity(doc)), identity(doc));
      assert.equal(doc.metadata.namespace, NAMESPACE, identity(doc));
      seen.add(identity(doc));
    }
    checkPlacement(docs);
    const deployments = docs.filter((doc) => doc.kind === "Deployment");
    for (const deployment of deployments) assert.equal(deployment.spec.revisionHistoryLimit, 5, identity(deployment));
    for (const [name, container] of Object.entries(RELEASE_CONTAINERS)) {
      const deployment = deployments.find((doc) => doc.metadata.name === name);
      if (deployment) assert.match(findContainer(deployment, container).image, PINNED_IMAGE, name);
    }
    if (stage === "solace") {
      assert.ok(!deployments.some((doc) => ["stalwart-a", "stalwart-b"].includes(doc.metadata.name)));
      const api = findResource(docs, "Deployment", "solace-api");
      checkGateway(api, docs, "edge");
      checkServiceTargets(network, api, "solace-api", "solace-api-direct");
      checkFrontend(network, docs);
      checkGateway(findResource(docs, "Deployment", "notifications"), docs, "mail-gate");
      checkGateway(findResource(docs, "Deployment", "solace-api-jobs"), docs, "mail-gate");
      for (const [name, container, command] of PROCESS_TYPES) {
        const deployment = findResource(docs, "Deployment", name);
        assert.deepEqual(findContainer(deployment, container).args, [command], name);
        assert.deepEqual(deployment.spec.template.spec.hostAliases, [{ ip: "127.0.0.1", hostnames: ["stalwart-gate.railway.internal"] }], name);
      }
      for (const name of ["stalwart-a-log-retention", "stalwart-b-log-retention"]) {
        const { spec } = findResource(docs, "CronJob", name);
        assert.equal(spec.successfulJobsHistoryLimit, 0, name);
        assert.equal(spec.failedJobsHistoryLimit, 2, name);
        assert.equal(spec.concurrencyPolicy, "Forbid", name);
      }
      checkRedis(docs, network);
      for (const name of ["app-database", "mail-database"]) {
        const { parameters } = findResource(docs, "Cluster", name).spec.postgresql;
        assert.equal(parameters.ssl_min_protocol_version, "TLSv1.3", name);
        assert.equal(parameters.ssl_groups, "X25519MLKEM768:X25519:prime256v1", name);
      }
      checkIngressRoutes(network);
      checkStalwartConfig(network, docs);
    } else {
      const replica = stage.replace("solace-", "");
      assert.deepEqual(deployments.map((doc) => doc.metadata.name), [replica]);
      const [deployment] = deployments;
      assert.ok(deployment.spec.minReadySeconds >= 60, replica);
      assert.deepEqual(deployment.spec.strategy, { type: "Recreate" }, replica);
      checkPodSecurity(deployment);
      checkMailDatabaseTls(deployment, docs);
      checkServiceTargets(network, deployment, "mail-live", "mail-public-direct");
      const gateway = findContainer(deployment, "gateway");
      const stalwart = findContainer(deployment, "stalwart");
      const primary = replica === "stalwart-a";
      assert.equal(deployment.spec.template.spec.nodeSelector["kubernetes.io/hostname"], primary ? "solace01" : "solace02");
      const hostname = stalwart.env.find((entry: Manifest) => entry.name === "STALWART_HOSTNAME")?.value;
      assert.equal(hostname, primary ? "mail-a.solace.internal" : "mail-b.solace.internal");
      const probe = gateway.readinessProbe;
      assert.deepEqual(probe.httpGet, { path: "/readyz", port: 8084, scheme: "HTTP" });
      assert.equal(probe.failureThreshold, 1);
      assert.equal(probe.initialDelaySeconds, 8);
      assert.equal(stalwart.readinessProbe.initialDelaySeconds, 8);
      assert.deepEqual(gateway.lifecycle.preStop, { sleep: { seconds: 20 } });
      const watcher = findContainer(deployment, "database-ca");
      const drainCommand = watcher.lifecycle.preStop.exec.command;
      assert.deepEqual(drainCommand, ["node", "/opt/mail/database-ca.mts", "--drain"], replica);
      const sleepSeconds = stalwart.lifecycle.preStop.sleep.seconds;
      assert.ok(sleepSeconds >= 24, replica);
      const hookSeconds = sleepSeconds + gateway.lifecycle.preStop.sleep.seconds;
      assert.ok(deployment.spec.template.spec.terminationGracePeriodSeconds >= hookSeconds + 10, replica);
      assert.ok(watcher.volumeMounts.some((mount: Manifest) => mount.name === "gateway-tmp" && mount.mountPath === "/tmp"), replica);
      assert.ok(!stalwart.volumeMounts.some((mount: Manifest) => mount.name === "gateway-tmp"), replica);
      assert.match(gateway.image, PINNED_IMAGE, replica);
      replicas.push({ fixture: checkGateway(deployment, docs, "config"), image: gateway.image, drainCommand, sleepSeconds });
    }
    console.log(`${stage}: rendered ${docs.length} resources`);
  }
  const [{ fixture, drainCommand, sleepSeconds }, second] = replicas;
  assert.deepEqual(fixture, second.fixture);
  assert.deepEqual(drainCommand, second.drainCommand);
  assert.equal(sleepSeconds, second.sleepSeconds);
  const alias = findResource(network, "Service", "mail-pg");
  assert.deepEqual(alias.spec.selector, { "cnpg.io/cluster": "mail-database", "cnpg.io/instanceRole": "primary" });
  console.log(`Networking: rendered ${network.length} resources, including the mail database alias`);
  if (!gatewayDir) return;
  mkdirSync(gatewayDir, { recursive: true });
  for (const key of ["haproxy.cfg", "admin-gate.lua", "database-ca.mts"]) writeFileSync(join(gatewayDir, key), fixture[key]);
  const images = new Set(replicas.map(({ image }) => image));
  writeFileSync(join(gatewayDir, "images"), `${[...images].join("\n")}\n`);
  writeFileSync(join(gatewayDir, "drain-command.json"), `${JSON.stringify({ drainCommand, sleepSeconds })}\n`);
}

function checkFrontend(network: Manifest[], workloads: Manifest[]): void {
  const web = findResource(workloads, "StatefulSet", "solace-web");
  checkServiceTargets(network, web, "solace-web");
  checkServiceTargets(network, web, "solace-web-near");
  const service = findResource(network, "Service", web.spec.serviceName);
  assert.equal(service.spec.clusterIP, "None");
  assert.equal(service.spec.publishNotReadyAddresses, true);
  const pod = web.spec.template.spec;
  assert.equal(pod.automountServiceAccountToken, false);
  assert.ok(!("initContainers" in pod));
  assert.deepEqual(pod.containers.map((container: Manifest) => container.name), ["frontend"]);
  assert.match(pod.containers[0].image, PINNED_IMAGE);
  assert.deepEqual(pod.containers[0].lifecycle.preStop, { sleep: { seconds: 5 } });
}

function checkMailDatabaseTls(deployment: Manifest, docs: Manifest[]): void {
  const { volumes } = deployment.spec.template.spec;
  const gateway = findContainer(deployment, "gateway");
  assert.equal(gateway.restartPolicy, "Always");
  assert.deepEqual(gateway.startupProbe.httpGet, { path: "/started", port: 8086 });
  assert.ok(deployment.spec.template.spec.initContainers.includes(gateway));
  const watcher = findContainer(deployment, "database-ca");
  assert.match(watcher.image, PINNED_IMAGE);
  assert.deepEqual(watcher.command, ["node", "/opt/mail/database-ca.mts"]);
  assert.deepEqual(watcher.readinessProbe.httpGet, { path: "/readyz", port: 8087 });
  assert.ok(!watcher.envFrom && !watcher.env);
  const { name } = volumes.find(
    (volume: Manifest) => volume.name === "config",
  ).configMap;
  const bootstrap = JSON.parse(
    findResource(docs, "ConfigMap", name).data["config.json"],
  );
  assert.equal(bootstrap.host, "127.0.0.1");
  assert.equal(bootstrap.port, 15432);
  assert.equal(bootstrap.useTls, false);
  assert.equal(bootstrap.allowInvalidCerts, false);
  assert.ok(
    gateway.env.some(
      (entry: Manifest) =>
        entry.name === "STALWART_DATABASE_CA_PATH" &&
        entry.value === "/etc/mail-database-ca/ca.crt",
    ),
  );
  assert.ok(
    gateway.volumeMounts.some(
      (mount: Manifest) =>
        mount.name === "mail-database-ca" &&
        mount.mountPath === "/etc/mail-database-ca" &&
        mount.readOnly === true,
    ),
  );
  const ca = volumes.find(
    (volume: Manifest) => volume.name === "mail-database-ca",
  );
  assert.equal(ca.secret.secretName, "mail-database-ca");
  assert.deepEqual(ca.secret.items, [{ key: "ca.crt", path: "ca.crt" }]);
}

function checkServiceTargets(network: Manifest[], workload: Manifest, ...services: string[]): void {
  const { metadata, spec } = workload.spec.template;
  const sidecars = (spec.initContainers ?? []).filter((container: Manifest) => container.restartPolicy === "Always");
  const declared = new Set();
  for (const { ports = [] } of [...spec.containers, ...sidecars]) {
    for (const port of ports) declared.add(port.containerPort).add(port.name);
  }
  for (const name of services) {
    const service = findResource(network, "Service", name);
    for (const [key, value] of Object.entries(service.spec.selector)) assert.equal(metadata.labels[key], value, name);
    for (const { targetPort } of service.spec.ports) {
      assert.ok(targetPort && declared.has(targetPort), `${name} targets the undeclared port ${targetPort}`);
    }
  }
}

function checkIngressRoutes(network: Manifest[]): void {
  const { metadata, spec: ingress } = findResource(network, "Ingress", "solace-public", PUBLIC_EDGE);
  const { rules, tls } = ingress;
  assert.equal(metadata.annotations["traefik.ingress.kubernetes.io/router.entrypoints"], "bunny");
  assert.equal(metadata.annotations["traefik.ingress.kubernetes.io/router.middlewares"], "no-store@file");
  const expectedPaths = {
    "api.solace.onl": [["/", "Prefix"]],
    "autodiscover.solace.onl": [
      ["/autodiscover/autodiscover.xml", "Exact"],
      ["/autodiscover/autodiscover.json", "Prefix"],
    ],
    "autoconfig.solace.onl": [
      ["/mail/config-v1.1.xml", "Exact"],
      ["/.well-known/autoconfig/mail/config-v1.1.xml", "Exact"],
      ["/.well-known/mail-v1.xml", "Exact"],
    ],
    "ua-auto-config.solace.onl": [
      ["/.well-known/user-agent-configuration.json", "Exact"],
      ["/.well-known/mail-v1.xml", "Exact"],
    ],
    "mta-sts.solace.onl": [["/.well-known/mta-sts.txt", "Exact"]],
    "mail.solace.onl": [["/", "Prefix"]],
  };
  const paths = rules.map(({ host, http }: Manifest) => [host, http.paths.map((path: Manifest) => [path.path, path.pathType])]);
  assert.equal(paths.length, Object.keys(expectedPaths).length);
  assert.deepEqual(Object.fromEntries(paths), expectedPaths);
  for (const { host, http } of rules) {
    const name = host === "api.solace.onl" ? "solace-api-direct" : "mail-public-direct";
    for (const { backend } of http.paths) assert.deepEqual(backend, { service: { name, port: { number: 8085 } } });
    const { spec } = findResource(network, "Service", name, PUBLIC_EDGE);
    assert.equal(spec.externalName, `${findResource(network, "Service", name).metadata.name}.${NAMESPACE}.svc.cluster.local`, name);
  }
  const { dnsNames, secretName, issuerRef } = findResource(network, "Certificate", "solace-public", PUBLIC_EDGE).spec;
  assert.equal(issuerRef.kind, "ClusterIssuer");
  for (const doc of network.filter(({ metadata }) => metadata.namespace === PUBLIC_EDGE)) {
    assert.ok(["Ingress", "Certificate"].includes(doc.kind) || doc.spec?.type === "ExternalName", identity(doc));
  }
  assert.deepEqual(tls, [{ hosts: dnsNames, secretName }]);
  // The shared proxy routes the website itself and only borrows this certificate.
  assert.deepEqual(dnsNames, ["solace.onl", ...rules.map((rule: Manifest) => rule.host)]);
}

function checkGateway(deployment: Manifest, docs: Manifest[], volume: string): Record<string, string> {
  const { volumes } = deployment.spec.template.spec;
  const { name } = volumes.find((entry: Manifest) => entry.name === volume).configMap;
  const config = findResource(docs, "ConfigMap", name);
  assert.equal(config.immutable, true, name);
  assert.ok("haproxy.cfg" in config.data, name);
  return config.data;
}

function checkStalwartConfig(network: Manifest[], docs: Manifest[]): void {
  const deployment = findResource(docs, "Deployment", "stalwart-config");
  checkPodSecurity(deployment);
  // Two plans must never be applied at the same time.
  assert.deepEqual(deployment.spec.strategy, { type: "Recreate" });
  const { containers, initContainers, volumes } = deployment.spec.template.spec;
  for (const { image, name } of [...initContainers, ...containers]) assert.match(image, PINNED_IMAGE, name);
  const { name } = volumes.find((entry: Manifest) => entry.name === "plan").configMap;
  const config = findResource(docs, "ConfigMap", name);
  assert.equal(config.immutable, true, name);
  // Flux must not expand the variables of the Sieve script in the plan.
  assert.equal(config.data["plan.ndjson"], readFileSync(join(ROOT, "solace-mail/stalwart-config/plan.ndjson"), "utf8"));
  const { selector } = findResource(network, "Service", "stalwart-management").spec;
  assert.deepEqual(selector, findResource(network, "Service", "mail-live").spec.selector);
}

function checkPodSecurity(workload: Manifest, volumeOwner?: 999 | 1000): void {
  const pod = workload.spec.template.spec;
  for (const { name, image, resources, securityContext } of [...(pod.initContainers ?? []), ...pod.containers]) {
    const label = `${workload.metadata.name}/${name}`;
    const effective = { ...pod.securityContext, ...securityContext };
    assert.equal(effective.runAsNonRoot, true, label);
    if (volumeOwner === undefined) {
      assert.ok(effective.runAsUser > 10000 && effective.runAsGroup > 10000, label);
    } else {
      // Changing the owner of existing Sentinel data requires a volume migration.
      assert.equal(effective.runAsUser, volumeOwner, label);
      assert.equal(effective.runAsGroup, volumeOwner, label);
      assert.equal(pod.securityContext.fsGroup, volumeOwner, label);
    }
    assert.equal(effective.seccompProfile.type, "RuntimeDefault", label);
    assert.equal(securityContext.allowPrivilegeEscalation, false, label);
    assert.equal(securityContext.readOnlyRootFilesystem, true, label);
    assert.ok(securityContext.capabilities.drop.includes("ALL"), label);
    for (const budget of [resources.requests, resources.limits]) assert.ok("cpu" in budget && "memory" in budget, label);
  }
}

// Pods that can start on the other VPS move there when theirs is lost.
const MOVABLE = ["solace-api-jobs", "solace-release-controller", "stalwart-config"];

/** The cluster keeps the login for the private images in one Secret; without it a pod can't pull them. */
function checkImages(name: string, pod: Manifest): void {
  const images: string[] = [...(pod.initContainers ?? []), ...pod.containers].map(({ image }: Manifest) => image);
  const login = images.some((image) => image.startsWith(PRIVATE_IMAGES)) ? [{ name: "chainguard" }] : undefined;
  assert.deepEqual(pod.imagePullSecrets, login, name);
  for (const image of images) {
    assert.ok(!image.startsWith("cgr.dev/") || image.startsWith("cgr.dev/chainguard/") || image.startsWith(PRIVATE_IMAGES), `${name}: ${image}`);
    assert.ok(!image.includes("/haproxy") || (image.startsWith(PRIVATE_IMAGES) && PINNED_IMAGE.test(image)), `${name}: ${image}`);
  }
}

/** Solace runs only on servers labelled for it; roan-server is a home machine whose outage must never stop mail. */
function checkPlacement(docs: Manifest[]): void {
  const nodes = new Set(["solace01", "solace02"]);
  const onVps = (key: string, values: string[]): boolean =>
    values.length > 0 &&
    ((key === "kubernetes.io/hostname" && values.every((value) => nodes.has(value))) ||
      (key === "roan.dev/solace" && values.every((value) => value === "true")));
  for (const doc of docs) {
    const pod =
      doc.kind === "Cluster" ? doc.spec.affinity
      : doc.kind === "CronJob" ? doc.spec.jobTemplate.spec.template.spec
      : ["Deployment", "StatefulSet", "DaemonSet", "Job"].includes(doc.kind) ? doc.spec.template.spec
      : undefined;
    if (!pod) continue;
    const { name } = doc.metadata;
    if (doc.kind !== "Cluster") checkImages(name, pod);
    if (["Cluster", "Deployment", "StatefulSet"].includes(doc.kind) && !MOVABLE.includes(name)) {
      for (const key of ["node.kubernetes.io/not-ready", "node.kubernetes.io/unreachable"]) {
        const toleration = pod.tolerations.find((entry: Manifest) => entry.key === key);
        assert.deepEqual(toleration, { key, operator: "Exists", effect: "NoExecute" }, `${identity(doc)} must stay on a node that loses contact`);
      }
    }
    // The witness only votes, and needs a third server so that a VPS that is cut off cannot elect its own Redis master.
    if (name === "mail-redis-sentinel-witness") {
      assert.deepEqual(pod.nodeSelector, { "kubernetes.io/hostname": "roan-server" }, name);
      continue;
    }
    const selected = Object.entries(pod.nodeSelector ?? {}).some(([key, value]) => onVps(key, [String(value)]));
    const nodeAffinity = doc.kind === "Cluster" ? pod.nodeAffinity : pod.affinity?.nodeAffinity;
    const terms = nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms ?? [];
    const required =
      terms.length > 0 &&
      terms.every((term: Manifest) =>
        (term.matchExpressions ?? []).some((rule: Manifest) => rule.operator === "In" && onVps(rule.key, rule.values ?? [])),
      );
    assert.ok(selected || required, `${identity(doc)} must be placed on a server of Solace`);
  }
}

function checkRedis(docs: Manifest[], network: Manifest[]): void {
  const sentinels = ["mail-redis-sentinel-a", "mail-redis-sentinel-b", "mail-redis-sentinel-witness"];
  const names = ["mail-redis", "mail-redis-replica", ...sentinels];
  const ips = Object.fromEntries(names.map((name) => [name, findResource(network, "Service", name).spec.clusterIP]));
  assert.equal(new Set(Object.values(ips)).size, names.length);
  for (const name of names) {
    const workload = findResource(docs, "StatefulSet", name);
    const command: string = workload.spec.template.spec.containers[0].command.at(-1);
    assert.ok(command.includes(ips[name]), name);
    if (sentinels.includes(name)) {
      checkPodSecurity(workload, 999);
      assert.ok(command.includes(`sentinel monitor solace ${ips["mail-redis"]} 6379`), name);
    } else assert.ok(sentinels.every((sentinel) => command.includes(ips[sentinel])), name);
  }
}

const { values } = parseArgs({ options: { flux: { type: "string", default: "flux" }, "gateway-dir": { type: "string" } } });
check(values.flux, values["gateway-dir"]);
