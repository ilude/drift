import { generateEarthDeposits } from "../data/resources";
import { STARTER_ENGINE, STARTER_HULLS } from "../data/ship-designs";
import { isSurveyable } from "../types";
import { drainCompletedShipbuilds, seedStartingColonies } from "./colonies";
import { createEngineDesign, createShipDesign } from "./designs";
import { findBody } from "./entities";
import { GameClock } from "./game-clock";
import { resetGameProgress, state } from "./state";

/** Initialize a new program after its bodies have been registered. Never called on save restore. */
export function initializeHomeworld(homeworldBodyName: string): void {
	resetGameProgress();
	drainCompletedShipbuilds();
	state.homeworldBodyName = homeworldBodyName;
	state.simTime = new GameClock(0);
	state.timeSpeed = 0;
	seedStartingColonies();

	const [home] = findBody(homeworldBodyName);
	if (home && isSurveyable(home))
		home.survey = { surveyLevel: 3, deposits: generateEarthDeposits() };

	const engine = createEngineDesign(STARTER_ENGINE);
	if (!engine.ok) return;
	for (const hull of STARTER_HULLS) {
		createShipDesign({ ...hull, engineDesignId: engine.value.id, engineCount: 1 });
	}
}
