// A small synthetic equipment-image stand-in for HTTP lifecycle fixtures.
export function withPreparationPhoto(payload: object): FormData {
  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQImWNgYPiPAw2gBADTeS/RBR0iXAAAAABJRU5ErkJggg==",
    "base64",
  );
  const form = new FormData();
  form.set("payload", JSON.stringify(payload));
  form.set(
    "cameraPhoto",
    new Blob([image], { type: "image/png" }),
    "preparation.png",
  );
  return form;
}
