// One flight for the repository-name refresh: while one ask is in flight, every caller waits on it.
import { describe, expect, test } from "bun:test";
import { singleFlight } from "../src/adapters/single-flight.ts";

describe("single flight", () => {
  test("while one run is in flight every caller waits on it, so the task runs once", async () => {
    let runs = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const flight = singleFlight(async () => {
      runs += 1;
      await gate;
      return "answer";
    });
    // Three callers in one synchronous turn: nothing here depends on timing.
    const answers = [flight(), flight(), flight()];
    await Promise.resolve();
    expect(runs).toBe(1);
    release();
    expect(await Promise.all(answers)).toEqual(["answer", "answer", "answer"]);
    expect(runs).toBe(1);
    // Once it has settled, the next caller starts a new run.
    expect(await flight()).toBe("answer");
    expect(runs).toBe(2);
  });

  test("a run that fails releases the flight, and every caller that waited on it sees the failure", async () => {
    let runs = 0;
    const flight = singleFlight(async () => {
      runs += 1;
      if (runs === 1) throw new Error("the record keeper could not be asked");
      return "recovered";
    });
    const settled = await Promise.allSettled([flight(), flight()]);
    expect(settled.map((each) => each.status)).toEqual(["rejected", "rejected"]);
    const reasons = settled.map((each) => (each as PromiseRejectedResult).reason.message);
    expect(reasons).toEqual(["the record keeper could not be asked", "the record keeper could not be asked"]);
    expect(await flight()).toBe("recovered");
    expect(runs).toBe(2);
  });
});
