/** A value that survives a JSON round trip unchanged: what a JSON column or a wire body can hold. */
export type JsonValue = string | number | boolean | null | readonly JsonValue[] | JsonObject;

/** A JSON object whose values are themselves JSON values. */
export interface JsonObject {
  readonly [key: string]: JsonValue;
}
