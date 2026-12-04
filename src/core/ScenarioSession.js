/** Own one scenario and dispatch its updates on the driver's simulation phase. */
export class ScenarioSession {
  #current = null;

  start(driver, ...args) {
    this.stop(this.#current?.driver);
    const session = { driver };
    this.#current = session;
    const failed = error => {
      if (this.#current === session) {
        try {
          this.stop(driver);
        } catch (stopError) {
          throw new AggregateError([error, stopError], 'Scenario start and teardown failed');
        }
      }
      throw error;
    };
    try {
      const result = driver.start(session, ...args);
      if (result instanceof Promise) return result.catch(failed);
      return result;
    } catch (error) {
      return failed(error);
    }
  }

  isCurrent(session) {
    return this.#current === session;
  }

  update(phase, ...args) {
    const driver = this.#current?.driver;
    if (driver && driver.phase === phase) return driver.update(...args);
  }

  stop(driver, ...args) {
    if (!this.#current || this.#current.driver !== driver) return false;
    this.#current = null;
    driver.stop(...args);
    return true;
  }
}
