function typeOf(schema) {
  if (typeof schema !== "object" || schema === null) return void 0;
  if (typeof schema.type === "string") return schema.type;
  return void 0;
}
function matchesType(type, value) {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    case "array":
      return Array.isArray(value);
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    default:
      return true;
  }
}
function at(path, key) {
  return path === "" ? String(key) : `${path}.${key}`;
}
function projectValue(schema, value, path = "", dropped = []) {
  if (typeof schema !== "object" || schema === null) return { value, dropped };
  if (value === void 0) return { value: void 0, dropped };
  if (Array.isArray(schema.oneOf)) return { value, dropped };
  const type = typeOf(schema);
  if (type === "array") {
    if (!Array.isArray(value)) return { value, dropped };
    const items = Array.isArray(schema.items) ? schema.items[0] : schema.items;
    const projectedItems = value.map((entry, index) => projectValue(items, entry, `${path}[${index}]`, dropped).value);
    return { value: projectedItems, dropped };
  }
  if (type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return { value, dropped };
    if (typeof schema.properties !== "object" || schema.properties === null) return { value, dropped };
    const projected = {};
    for (const [key, propertySchema] of Object.entries(schema.properties)) {
      const next = value[key];
      if (next === void 0) {
        if (Object.hasOwn(value, key)) dropped.push({ path: at(path, key), reason: "undefined (not representable in JSON)" });
        continue;
      }
      projected[key] = projectValue(propertySchema, next, at(path, key), dropped).value;
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (Object.hasOwn(schema.properties, key)) continue;
        dropped.push({ path: at(path, key), reason: "not declared in the output schema" });
      }
    } else {
      for (const [key, next] of Object.entries(value)) {
        if (Object.hasOwn(schema.properties, key)) continue;
        if (next === void 0) continue;
        projected[key] = next;
      }
    }
    return { value: projected, dropped };
  }
  return { value, dropped };
}
function validateValue(schema, value, path = "") {
  if (typeof schema !== "object" || schema === null) return [];
  const label = path === "" ? "value" : path;
  if (Array.isArray(schema.oneOf)) {
    const matched = schema.oneOf.some((branch) => {
      const type2 = typeOf(branch);
      return type2 === void 0 ? true : matchesType(type2, value);
    });
    return matched ? [] : [`${label} matches none of the declared oneOf branches (got ${describe(value)})`];
  }
  const type = typeOf(schema);
  if (type !== void 0 && !matchesType(type, value)) {
    return [`${label} should be ${type} but is ${describe(value)}`];
  }
  if (type === "array") {
    if (!Array.isArray(value)) return [];
    const items = Array.isArray(schema.items) ? schema.items[0] : schema.items;
    return value.flatMap((entry, index) => validateValue(items, entry, `${label}[${index}]`));
  }
  if (type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
    const errors = [];
    const properties = schema.properties ?? {};
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const [key, propertySchema] of Object.entries(properties)) {
      const missing = !Object.hasOwn(value, key) || value[key] === void 0;
      if (propertySchema?.required === true && missing) {
        errors.push(`${at(label, key)} is required but absent`);
        continue;
      }
      if (missing) continue;
      errors.push(...validateValue(propertySchema, value[key], at(label, key)));
    }
    for (const key of required) {
      if (!Object.hasOwn(value, key) || value[key] === void 0) errors.push(`${at(label, key)} is required but absent`);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (Object.hasOwn(properties, key)) continue;
        errors.push(`${at(label, key)} is not a declared property (additionalProperties: false)`);
      }
    }
    return errors;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return [`${label} should be one of ${JSON.stringify(schema.enum)} but is ${describe(value)}`];
  }
  return [];
}
function describe(value) {
  if (value === null) return "null";
  if (value === void 0) return "undefined";
  if (Array.isArray(value)) return `an array of ${value.length}`;
  if (typeof value === "object") return `an object with keys ${JSON.stringify(Object.keys(value).slice(0, 6))}`;
  return `${typeof value} ${JSON.stringify(value)}`;
}
export {
  projectValue,
  validateValue
};
