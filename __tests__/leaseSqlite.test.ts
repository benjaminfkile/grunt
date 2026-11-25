// Lease checks against a real in-memory SQLite. leased_until is written as a
// Date, which knex stores as epoch milliseconds; the checks once compared it
// against ISO strings, and SQLite sorts every number before every string, so
// every lease looked expired: a task that timed out was reclaimed a minute
// later and its one failure counted twice. Mocking the knex chain cannot see
// that, so these run the real SQL.

import knex, { Knex } from "knex";
import {
  hasActiveLeasedTask,
  reclaimExpiredLeaseTasks,
  renewTaskLease,
} from "../src/db/tasks";

let db: Knex;

beforeAll(async () => {
  db = knex({
    client: "better-sqlite3",
    connection: { filename: ":memory:" },
    useNullAsDefault: true,
  });
  await db.schema.createTable("tasks", (table) => {
    table.increments("id").primary();
    table.integer("repo_id").notNullable();
    table.text("status").notNullable().defaultTo("pending");
    table.integer("retry_count").notNullable().defaultTo(0);
    table.text("worker_id").nullable();
    table.timestamp("leased_until").nullable();
  });
  await db.schema.createTable("task_events", (table) => {
    table.increments("id").primary();
    table.integer("task_id").notNullable();
    table.datetime("ts").notNullable().defaultTo(db.fn.now());
    table.text("event").notNullable();
    table.text("data").nullable();
  });
});

afterAll(async () => {
  await db.destroy();
});

beforeEach(async () => {
  await db("task_events").delete();
  await db("tasks").delete();
});

async function activeTask(leaseSeconds: number): Promise<number> {
  const [id] = await db("tasks").insert({
    repo_id: 1,
    status: "active",
    retry_count: 1,
    worker_id: "host:1",
  });
  await renewTaskLease(db, id, leaseSeconds);
  return id;
}

describe("leases in SQLite", () => {
  it("reclaim leaves a task whose lease is still valid alone", async () => {
    const id = await activeTask(60 * 60);
    const result = await reclaimExpiredLeaseTasks(db, 1, 3);
    expect(result).toEqual({ resetToPending: 0, markedFailed: 0 });
    const row = await db("tasks").where({ id }).first();
    expect(row.status).toBe("active");
    expect(row.retry_count).toBe(1);
  });

  it("reclaim resets a task whose lease has expired, counting one retry", async () => {
    const id = await activeTask(-60);
    const result = await reclaimExpiredLeaseTasks(db, 1, 3);
    expect(result).toEqual({ resetToPending: 1, markedFailed: 0 });
    const row = await db("tasks").where({ id }).first();
    expect(row.status).toBe("pending");
    expect(row.retry_count).toBe(2);
    expect(row.leased_until).toBeNull();
  });

  it("hasActiveLeasedTask sees a valid lease and not an expired one", async () => {
    const id = await activeTask(60 * 60);
    expect(await hasActiveLeasedTask(db)).toBe(true);
    await renewTaskLease(db, id, -60);
    expect(await hasActiveLeasedTask(db)).toBe(false);
  });
});
