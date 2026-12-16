/** The model shape shared by protocol payloads and command results. */
import type { Api, Model } from "@earendil-works/pi-ai";

/** A model as get_available_models and cycle_model return it. */
export type WireModel = Model<Api>;
