import { SkillsManagerError } from '../../shared/errors.js';
export class AdoptService {
    adopt(_view, _skill, _alsoConsumers = []) {
        throw new SkillsManagerError('adopt_removed', 'Adopt from hub views/ is removed. Place the skill under hub skills/ then distribute.');
    }
}
//# sourceMappingURL=adopt-service.js.map