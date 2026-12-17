import { AssistantOrb } from "./AssistantOrb";

/** Empty start of every mode: just the face. */
export function StartScreen() {
  return (
    <div className="start">
      <AssistantOrb />
    </div>
  );
}
