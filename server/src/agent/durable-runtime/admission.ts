/** A successful native lookup under the driver lock proved that the original
 * request was never admitted. A storage, lock or configuration error is not
 * evidence of absence. This is an application admission failure, not a native
 * task settlement. */
export class DurableNotAdmittedError extends Error {
  constructor() {
    super("Original Durable submission was never admitted.");
    this.name = "DurableNotAdmittedError";
  }
}
