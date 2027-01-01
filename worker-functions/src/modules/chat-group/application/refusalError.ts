/** Base of a typed refusal of this module: fixed `name` and message, one distinct class per call. */
export const refusalError = (name: string, message: string) =>
  class extends Error {
    constructor() {
      super(message);
      this.name = name;
    }
  };
