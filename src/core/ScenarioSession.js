/** Own one scenario and dispatch its updates on the driver's simulation phase. */
export class ScenarioSession {
  #current = null;

  start(driver, ...args) {
    this.stop(this.#current?.driver);
    const session = { driver };
    this.#current = session;
    try {
      return driver.start(session, ...args);
    } catch (error) {
      if (this.#current === session) {
        try {
          this.stop(driver);
        } catch (stopError) {
          throw new AggregateError([error, stopError], 'Scenario start and teardown failed');
        }
      }
      throw error;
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
