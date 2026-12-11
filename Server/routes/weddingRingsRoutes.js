const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/adminWeddingRingsController');
const catalogue = require('../controllers/adminWeddingCatalogueController');
const { adminAuth } = require('../middleware/adminAuth');

router.use(adminAuth);

router.get('/stats',                       ctrl.getStats);
router.get('/sub-types',                   ctrl.getSubTypes);
router.get('/',                            ctrl.getDesigns);
router.get('/:id/variants',                ctrl.getVariants);
router.patch('/variants/bulk',             ctrl.bulkUpdateVariants);
router.patch('/variants/:variantId',       ctrl.updateVariant);
router.patch('/:id/toggle-status',         ctrl.toggleDesignStatus);
// Allied Gold catalogue (wedding_variations): bulk price refresh by SKU
router.put('/catalogue-prices',            catalogue.updateCataloguePrices);
// Catalogue design text: names, collection labels, PDP copy
router.put('/catalogue-designs',           catalogue.updateCatalogueDesigns);

module.exports = router;
