/** No game document has this id: it was never saved, or it was deleted. */
export class GameNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GameNotFoundError";
  }
}
