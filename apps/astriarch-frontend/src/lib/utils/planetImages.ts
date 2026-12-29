import { PlanetType } from 'astriarch-engine';
import planetAsteroidImage from '#lib/assets/images/planet-asteroid.png';
import planetDeadImage from '#lib/assets/images/planet-dead.png';
import planetAridImage from '#lib/assets/images/planet-arid.png';
import planetTerrestrialImage from '#lib/assets/images/planet-terestrial.png';

/** The planet texture for a planet type: the galaxy canvas and the planet header use the same one. */
export function planetImageUrl(planetType: PlanetType): string {
	switch (planetType) {
		case PlanetType.AsteroidBelt:
			return planetAsteroidImage;
		case PlanetType.DeadPlanet:
			return planetDeadImage;
		case PlanetType.PlanetClass1: // Arid
			return planetAridImage;
		case PlanetType.PlanetClass2: // Terrestrial
			return planetTerrestrialImage;
		default:
			return planetAridImage;
	}
}
