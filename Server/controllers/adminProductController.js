const { getModels } = require('../models');
const { Op } = require('sequelize');
const { generateUniqueSlug, generateSKU, parseNivodaConfig } = require('../services/productHelpers');
const { processUploadedFiles, applyMetalPreviewUpdates } = require('../services/imageService');

const getModelInstance = () => {
  const models = getModels();
  if (!models.Product || !models.Category || !models.Collection || !models.ProductImage || !models.ProductVideo || !models.ProductVariant || !models.ProductMetals || !models.ProductSizes || !models.RingTypes || !models.StoneShapes || !models.StoneTypes) {
    throw new Error('Models not initialized properly');
  }
  return models;
};

// Get all products with pagination and filters for admin
const getProducts = async (req, res) => {
  try {
    const { Product, Category, Collection, ProductImage, ProductVariant, ProductRingSpecs, ProductPricingConfig } = getModelInstance();

    const ALLOWED_SORT_COLUMNS = ['name', 'sku', 'base_price', 'created_at', 'updated_at', 'sort_order', 'is_active', 'is_featured'];
    const {
      page = 1,
      limit = 10,
      search = '',
      category = '',
      collection = '',
      status = '',
      featured = '',
      liveStock = '',
      jewelryCategory = '',
      sortOrder = 'DESC'
    } = req.query;
    const rawSortBy = req.query.sortBy || 'created_at';
    const sortBy = ALLOWED_SORT_COLUMNS.includes(rawSortBy) ? rawSortBy : 'created_at';

    const offset = (parseInt(page) - 1) * parseInt(limit);

    // Build where conditions
    const whereConditions = {};

    if (search) {
      whereConditions[Op.or] = [
        { name: { [Op.iLike]: `%${search}%` } },
        { description: { [Op.iLike]: `%${search}%` } },
        { sku: { [Op.iLike]: `%${search}%` } }
      ];
    }

    if (status !== '') {
      whereConditions.is_active = status === 'active';
    }

    if (featured !== '') {
      whereConditions.is_featured = featured === 'true';
    }

    if (liveStock !== '') {
      whereConditions.is_live_stock = liveStock === 'true';
    }

    if (category) {
      whereConditions.category_id = category;
    }

    if (collection) {
      whereConditions.collection_id = collection;
    }

    if (jewelryCategory) {
      whereConditions.jewelry_sub_type_id = jewelryCategory;
    }

    const { count, rows: products } = await Product.findAndCountAll({
      where: whereConditions,
      include: [
        {
          model: Category,
          as: 'category',
          attributes: ['id', 'name', 'slug']
        },
        {
          model: Collection,
          as: 'collection',
          attributes: ['id', 'name', 'slug'],
          required: false
        },
        {
          model: ProductImage,
          as: 'images',
          required: false,
          separate: true,
          attributes: ['id', 'image_url', 'alt_text', 'is_primary', 'sort_order', 'product_id'],
          order: [['is_primary', 'DESC'], ['sort_order', 'ASC']],
          limit: 1
        },
        {
          model: ProductVariant,
          as: 'variants',
          required: false,
          attributes: ['id', 'variant_name', 'price_adjustment', 'stock_quantity']
        },
        ...(ProductRingSpecs ? [{
          model: ProductRingSpecs,
          as: 'ringSpecs',
          required: false,
          attributes: ['silver_wt', 'gold_9kt_wt', 'gold_14kt_wt', 'gold_18kt_wt', 'platinum_wt', 'cs1_carats', 'cs1_shape']
        }] : []),
        ...(ProductPricingConfig ? [{
          model: ProductPricingConfig,
          as: 'pricingConfig',
          required: false,
          attributes: ['last_calculated_at', 'calculated_prices', 'price_overrides']
        }] : []),
      ],
      order: [[sortBy, sortOrder.toUpperCase()]],
      limit: parseInt(limit),
      offset,
      distinct: true
    });

    const totalPages = Math.ceil(count / parseInt(limit));

    // Transform products for admin view
    const transformedProducts = products.map(product => {
      const primaryImage = product.images[0];
      const totalVariants = product.variants.length;
      const totalStock = product.variants.reduce((sum, variant) => sum + (variant.stock_quantity || 0), 0) + product.stock_quantity;

      return {
        id: product.id,
        name: product.name,
        slug: product.slug,
        sku: product.sku,
        base_price: parseFloat(product.base_price),
        sale_price: product.sale_price ? parseFloat(product.sale_price) : null,
        currency: product.currency,
        category: product.category,
        collection: product.collection,
        is_active: product.is_active,
        is_featured: product.is_featured,
        in_stock: product.in_stock,
        is_live_stock: product.is_live_stock,
        stock_quantity: totalStock,
        variants_count: totalVariants,
        primary_image: primaryImage ? primaryImage.image_url : null,
        created_at: product.created_at,
        updated_at: product.updated_at,
        price_range: (() => {
          const overrides = product.pricingConfig?.price_overrides;
          if (!overrides || typeof overrides !== 'object') return null;
          const vals = Object.values(overrides).map(v => parseFloat(v)).filter(v => v > 0);
          if (vals.length === 0) return null;
          return { min: Math.min(...vals), max: Math.max(...vals) };
        })(),
        price_change_pct: (() => {
          const cp = product.pricingConfig?.calculated_prices;
          if (!cp) return null;
          const overrides = product.pricingConfig?.price_overrides;
          const preferred = ['gold_18kt', 'gold_18kt_yellow', 'gold_18kt_rose', 'gold_14kt', 'gold_14kt_yellow', 'gold_14kt_rose', 'gold_9kt', 'gold_9kt_yellow', 'gold_9kt_rose', 'platinum', 'silver'];
          const refPrice = (() => {
            if (overrides) {
              const k = preferred.find(k => overrides[k] && parseFloat(overrides[k]) > 0);
              return k ? parseFloat(overrides[k]) : null;
            }
            const metal = preferred.find(k => cp[k]?.available && cp[k]?.final_price > 0);
            return metal ? cp[metal].final_price : null;
          })();
          if (!refPrice) return null;
          const base = parseFloat(product.base_price);
          if (!base) return null;
          return parseFloat(((refPrice - base) / base * 100).toFixed(1));
        })(),
        ring_spec_status: (() => {
          const s = product.ringSpecs;
          const p = product.pricingConfig;
          if (!s) return 'no_specs';
          const hasWeights = s.silver_wt || s.gold_9kt_wt || s.gold_14kt_wt || s.gold_18kt_wt || s.platinum_wt;
          const hasDiamond = s.cs1_carats;
          const hasPricing = p?.last_calculated_at;
          if (hasWeights && hasDiamond && hasPricing) return 'complete';
          if (hasWeights && hasDiamond) return 'needs_pricing';
          if (hasWeights) return 'missing_diamond';
          if (hasDiamond) return 'missing_weights';
          return 'incomplete';
        })(),
      };
    });

    res.json({
      success: true,
      data: {
        products: transformedProducts,
        pagination: {
          currentPage: parseInt(page),
          totalPages,
          totalItems: count,
          limit: parseInt(limit),
          hasNext: parseInt(page) < totalPages,
          hasPrev: parseInt(page) > 1
        }
      }
    });
  } catch (error) {
    console.error('Error fetching products:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch products',
      error: error.message
    });
  }
};

// Get single product by ID for admin
const getProductById = async (req, res) => {
  try {
    const { Product, Category, Collection, ProductImage, ProductVideo, ProductVariant, RingTypes, StoneShapes, StoneTypes, ProductMetals, DiamondSizes } = getModelInstance();
    const { id } = req.params;

    const product = await Product.findByPk(id, {
      include: [
        {
          model: Category,
          as: 'category',
          attributes: ['id', 'name', 'slug']
        },
        {
          model: Collection,
          as: 'collection',
          attributes: ['id', 'name', 'slug'],
          required: false
        },
        {
          model: ProductImage,
          as: 'images',
          attributes: ['id', 'image_url', 'alt_text', 'is_primary', 'sort_order', 'metal_id', 'is_metal_preview', 'diamond_size_id', 'is_diamond_size_preview', 'gemstone_type'],
          order: [['sort_order', 'ASC']]
        },
        {
          model: ProductVideo,
          as: 'videos',
          attributes: ['id', 'video_url', 'video_type', 'title', 'description', 'sort_order', 'metal_id'],
          order: [['sort_order', 'ASC']]
        },
        {
          model: ProductVariant,
          as: 'variants',
          attributes: [
            'id', 'variant_name', 'sku', 'price_adjustment',
            'metal_type', 'metal_color', 'size', 'gemstone_type',
            'gemstone_carat', 'stock_quantity', 'is_active'
          ],
          order: [['variant_name', 'ASC']]
        },
        {
          model: RingTypes,
          as: 'ringTypes',
          attributes: ['id', 'name', 'slug'],
          through: { attributes: [] }
        },
        {
          model: StoneShapes,
          as: 'stoneShapes',
          attributes: ['id', 'name', 'slug'],
          through: { attributes: [] }
        },
        {
          model: StoneTypes,
          as: 'gemstones',
          attributes: ['id', 'name', 'slug'],
          through: { attributes: [] },
          required: false
        },
        {
          model: ProductMetals,
          as: 'metals',
          attributes: ['id', 'name', 'color_code'],
          through: { attributes: ['mount_price'] }
        },
        {
          model: DiamondSizes,
          as: 'diamondSizes',
          attributes: ['id', 'name', 'display_name', 'sort_order'],
          through: { attributes: [] },
          required: false
        }
      ]
    });

    if (!product) {
      return res.status(404).json({
        success: false,
        message: 'Product not found'
      });
    }

    res.json({
      success: true,
      data: product
    });
  } catch (error) {
    console.error('Error fetching product:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch product',
      error: error.message
    });
  }
};

// Create new product
const createProduct = async (req, res) => {
  try {
    console.log('DEBUG createProduct: Request received');
    console.log('DEBUG: Request body keys:', Object.keys(req.body));
    console.log('DEBUG: Files:', req.files ? req.files.length : 0);

    const {
      Product,
      Category,
      Collection,
      ProductImage,
      ProductVideo,
      ProductVariant,
      RingTypes,
      StoneShapes,
      StoneTypes,
      ProductMetals,
      ProductRingTypes,
      ProductStoneShapes,
      ProductMetalsJunction,
      ProductDiamondSizes
    } = getModelInstance();

    const {
      name,
      description,
      short_description,
      sku: providedSku,
      base_price,
      sale_price,
      currency = 'GBP',
      category_id,
      collection_id,
      ring_type_ids = [],
      ring_styles = [],
      stone_shape_ids = [],
      stone_type_id = null,
      metal_ids = [],
      diamond_size_ids = [],
      jewelry_sub_type_id = null,
      is_active = true,
      is_featured = false,
      in_stock = true,
      is_live_stock = false,
      stock_quantity = 0,
      // Made on Request fields
      is_made_on_request = false,
      made_on_request_lead_time = '4-6 weeks',
      made_on_request_message = '',
      weight,
      dimensions,
      care_instructions,
      warranty_info,
      meta_title,
      meta_description,
      images = [],
      videos = [],
      variants = [],
      nivoda_options_config
    } = req.body;

    console.log('DEBUG: Extracted name:', name, 'category_id:', category_id, 'base_price:', base_price);

    // Validation
    if (!name || !category_id) {
      console.error('DEBUG: Validation failed - name or category_id missing');
      return res.status(400).json({
        success: false,
        message: 'Name and category are required',
        received: { name, category_id }
      });
    }

    // Get category for SKU generation
    const category = await Category.findByPk(category_id);
    if (!category) {
      return res.status(400).json({
        success: false,
        message: 'Invalid category ID'
      });
    }

    // Generate unique slug and use provided SKU or generate one
    const slug = await generateUniqueSlug(name, Product);
    const sku = providedSku && providedSku.trim() !== '' ? providedSku.trim() : generateSKU(name, category.slug);

    const processedNivodaConfig = parseNivodaConfig(nivoda_options_config);

    // Create product
    const product = await Product.create({
      name,
      slug,
      description,
      short_description,
      sku,
      base_price,
      sale_price,
      currency,
      category_id,
      collection_id: collection_id || null,
      jewelry_sub_type_id: jewelry_sub_type_id || null,
      is_active,
      is_featured,
      in_stock,
      is_live_stock,
      stock_quantity,
      // Made on Request fields
      is_made_on_request,
      made_on_request_lead_time: is_made_on_request ? made_on_request_lead_time : null,
      made_on_request_message: is_made_on_request ? made_on_request_message : null,
      weight,
      dimensions,
      care_instructions,
      warranty_info,
      meta_title: meta_title || name,
      meta_description: meta_description || short_description,
      nivoda_options_config: processedNivodaConfig,
      ring_styles: Array.isArray(ring_styles) ? ring_styles : []
    });

    // Create product images if provided
    if (images && images.length > 0) {
      const imagePromises = images.map((image, index) =>
        ProductImage.create({
          product_id: product.id,
          image_url: image.url,
          alt_text: image.alt_text || name,
          is_primary: index === 0,
          sort_order: index,
          metal_id: image.metal_id || null
        })
      );
      await Promise.all(imagePromises);
    }

    // Create product videos if provided
    if (videos && videos.length > 0) {
      const videoPromises = videos.map((video, index) =>
        ProductVideo.create({
          product_id: product.id,
          video_url: video.url,
          title: video.title || name,
          description: video.description || '',
          sort_order: index,
          metal_id: video.metal_id || null
        })
      );
      await Promise.all(videoPromises);
    }

    // Create many-to-many relationships
    const relationshipPromises = [];

    // Ring type relationships
    if (ring_type_ids && ring_type_ids.length > 0) {
      const ringTypePromises = ring_type_ids.map(ringTypeId =>
        ProductRingTypes.create({
          product_id: product.id,
          ring_type_id: ringTypeId
        })
      );
      relationshipPromises.push(...ringTypePromises);
    }

    // Stone shape relationships
    if (stone_shape_ids && stone_shape_ids.length > 0) {
      const stoneShapePromises = stone_shape_ids.map(stoneShapeId =>
        ProductStoneShapes.create({
          product_id: product.id,
          stone_shape_id: stoneShapeId
        })
      );
      relationshipPromises.push(...stoneShapePromises);
    }

    // Stone type (gemstone) — single selection stored via junction
    if (stone_type_id) {
      relationshipPromises.push(
        ProductStoneTypes.create({
          product_id: product.id,
          stone_type_id
        }).catch(() => {}) // ignore duplicate if already exists
      );
    }

    // Metal relationships
    if (metal_ids && metal_ids.length > 0) {
      const metalPromises = metal_ids.map(metalId =>
        ProductMetalsJunction.create({
          product_id: product.id,
          metal_id: metalId
        })
      );
      relationshipPromises.push(...metalPromises);
    }

    // Diamond size relationships (for Engagement Rings)
    if (diamond_size_ids && diamond_size_ids.length > 0 && ProductDiamondSizes) {
      const diamondSizePromises = diamond_size_ids.map(diamondSizeId =>
        ProductDiamondSizes.create({
          product_id: product.id,
          diamond_size_id: diamondSizeId
        })
      );
      relationshipPromises.push(...diamondSizePromises);
    }

    // Execute all relationship promises
    if (relationshipPromises.length > 0) {
      await Promise.all(relationshipPromises);
    }

    // Create product variants if provided
    if (variants && variants.length > 0) {
      const variantPromises = variants.map(variant =>
        ProductVariant.create({
          product_id: product.id,
          ...variant,
          sku: variant.sku || `${sku}-${variant.variant_name.substring(0, 3).toUpperCase()}`
        })
      );
      await Promise.all(variantPromises);
    }

    // Fetch the complete product with relationships
    const createdProduct = await Product.findByPk(product.id, {
      include: [
        { model: Category, as: 'category' },
        { model: Collection, as: 'collection', required: false },
        { model: ProductImage, as: 'images' },
        { model: ProductVideo, as: 'videos' },
        { model: ProductVariant, as: 'variants' },
        { model: RingTypes, as: 'ringTypes' },
        { model: StoneShapes, as: 'stoneShapes' },
        { model: StoneTypes, as: 'gemstones', required: false },
        { model: ProductMetals, as: 'metals' }
      ]
    });

    res.status(201).json({
      success: true,
      message: 'Product created successfully',
      data: createdProduct
    });
  } catch (error) {
    console.error('Error creating product:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create product',
      error: error.message
    });
  }
};

// Update product
const updateProduct = async (req, res) => {
  try {
    const {
      Product,
      Category,
      Collection,
      ProductImage,
      ProductVideo,
      ProductVariant,
      RingTypes,
      StoneShapes,
      StoneTypes,
      ProductMetals,
      ProductRingTypes,
      ProductStoneShapes,
      ProductStoneTypes,
      ProductMetalsJunction,
      DiamondSizes,
      ProductDiamondSizes
    } = getModelInstance();
    const { id } = req.params;

    const product = await Product.findByPk(id);
    if (!product) {
      return res.status(404).json({
        success: false,
        message: 'Product not found'
      });
    }

    // Extract relationship IDs from request body. No defaults: a list that isn't sent
    // stays undefined and is left alone below (an empty list still clears it). With
    // `= []` defaults, any update that omitted them wiped the product's metals,
    // mount prices, ring types, stone shapes and diamond sizes.
    const {
      ring_type_ids,
      stone_shape_ids,
      stone_type_id,
      metal_ids,
      diamond_size_ids,
      nivoda_options_config,
      metal_mount_prices,        // { [metalId]: price } — per-metal mount prices
      ...productData
    } = req.body;

    // Update slug if name changed
    let updateData = { ...productData };
    if (req.body.name && req.body.name !== product.name) {
      updateData.slug = await generateUniqueSlug(req.body.name, Product);
    }

    // Convert empty strings to null for numeric fields
    if (updateData.sale_price === '') updateData.sale_price = null;
    if (updateData.base_price === '') updateData.base_price = null;
    if (updateData.stock_quantity === '') updateData.stock_quantity = null;
    if (updateData.weight === '') updateData.weight = null;
    if (updateData.collection_id === '') updateData.collection_id = null;

    // Explicitly parse boolean fields from FormData strings
    const booleanFields = ['nivoda_enabled', 'show_stone_type', 'show_carat', 'show_clarity', 'show_colour', 'show_cut', 'show_certificate', 'is_active', 'is_featured', 'in_stock', 'is_live_stock', 'is_made_on_request'];
    for (const field of booleanFields) {
      if (updateData[field] === 'true') updateData[field] = true;
      else if (updateData[field] === 'false') updateData[field] = false;
    }

    // When Nivoda is enabled, auto-enable all stone display options
    if (updateData.nivoda_enabled === true) {
      updateData.show_stone_type = true;
      updateData.show_carat = true;
      updateData.show_clarity = true;
      updateData.show_colour = true;
      updateData.show_cut = true;
    }

    // Handle Made on Request fields
    if (updateData.is_made_on_request === false) {
      updateData.made_on_request_lead_time = null;
      updateData.made_on_request_message = null;
    }
    if (updateData.made_on_request_message === '') updateData.made_on_request_message = null;

    if (nivoda_options_config) {
      updateData.nivoda_options_config = parseNivodaConfig(nivoda_options_config);
    }

    await product.update(updateData);

    // Update many-to-many relationships
    const relationshipPromises = [];

    // Update ring type relationships
    if (ring_type_ids !== undefined) {
      // Delete existing ring type relationships
      await ProductRingTypes.destroy({
        where: { product_id: id }
      });

      // Create new ring type relationships
      if (ring_type_ids && ring_type_ids.length > 0) {
        const ringTypePromises = ring_type_ids.map(ringTypeId =>
          ProductRingTypes.create({
            product_id: id,
            ring_type_id: ringTypeId
          })
        );
        relationshipPromises.push(...ringTypePromises);
      }
    }

    // Update stone shape relationships
    if (stone_shape_ids !== undefined) {
      // Delete existing stone shape relationships
      await ProductStoneShapes.destroy({
        where: { product_id: id }
      });

      // Create new stone shape relationships
      if (stone_shape_ids && stone_shape_ids.length > 0) {
        const stoneShapePromises = stone_shape_ids.map(stoneShapeId =>
          ProductStoneShapes.create({
            product_id: id,
            stone_shape_id: stoneShapeId
          })
        );
        relationshipPromises.push(...stoneShapePromises);
      }
    }

    // Update stone type (gemstone) relationship — via junction
    if (stone_type_id !== undefined) {
      await ProductStoneTypes.destroy({ where: { product_id: id } });
      if (stone_type_id) {
        await ProductStoneTypes.create({ product_id: id, stone_type_id }).catch(() => {});
      }
    }

    // Update metal relationships (with per-metal mount prices)
    if (metal_ids !== undefined) {
      await ProductMetalsJunction.destroy({ where: { product_id: id } });

      if (metal_ids && metal_ids.length > 0) {
        const parsedMountPrices = metal_mount_prices
          ? (typeof metal_mount_prices === 'string' ? JSON.parse(metal_mount_prices) : metal_mount_prices)
          : {};

        const metalPromises = metal_ids.map(metalId =>
          ProductMetalsJunction.create({
            product_id: id,
            metal_id: metalId,
            mount_price: parsedMountPrices[metalId] ? parseFloat(parsedMountPrices[metalId]) : null
          })
        );
        relationshipPromises.push(...metalPromises);
      }
    }

    // Update diamond size relationships (for Engagement Rings)
    if (diamond_size_ids !== undefined && ProductDiamondSizes) {
      // Delete existing diamond size relationships
      await ProductDiamondSizes.destroy({
        where: { product_id: id }
      });

      // Create new diamond size relationships
      if (diamond_size_ids && diamond_size_ids.length > 0) {
        const diamondSizePromises = diamond_size_ids.map(diamondSizeId =>
          ProductDiamondSizes.create({
            product_id: id,
            diamond_size_id: diamondSizeId
          })
        );
        relationshipPromises.push(...diamondSizePromises);
      }
    }

    // Execute all relationship promises
    if (relationshipPromises.length > 0) {
      await Promise.all(relationshipPromises);
    }

    await applyMetalPreviewUpdates(ProductImage, id, req.body.metalPreviewUpdates);

    // Fetch updated product with relationships
    const updatedProduct = await Product.findByPk(id, {
      include: [
        { model: Category, as: 'category' },
        { model: Collection, as: 'collection', required: false },
        {
          model: ProductImage,
          as: 'images',
          attributes: ['id', 'image_url', 'alt_text', 'is_primary', 'sort_order', 'metal_id', 'is_metal_preview', 'diamond_size_id', 'is_diamond_size_preview', 'gemstone_type'],
          order: [['sort_order', 'ASC']]
        },
        {
          model: ProductVideo,
          as: 'videos',
          attributes: ['id', 'video_url', 'video_type', 'title', 'description', 'sort_order', 'metal_id'],
          order: [['sort_order', 'ASC']]
        },
        { model: ProductVariant, as: 'variants' },
        {
          model: RingTypes,
          as: 'ringTypes',
          attributes: ['id', 'name', 'slug'],
          through: { attributes: [] }
        },
        {
          model: StoneShapes,
          as: 'stoneShapes',
          attributes: ['id', 'name', 'slug'],
          through: { attributes: [] }
        },
        {
          model: StoneTypes,
          as: 'gemstones',
          attributes: ['id', 'name', 'slug'],
          through: { attributes: [] },
          required: false
        },
        {
          model: ProductMetals,
          as: 'metals',
          attributes: ['id', 'name', 'color_code'],
          through: { attributes: ['mount_price'] }
        },
        {
          model: DiamondSizes,
          as: 'diamondSizes',
          attributes: ['id', 'name', 'display_name', 'sort_order'],
          through: { attributes: [] },
          required: false
        }
      ]
    });

    res.json({
      success: true,
      message: 'Product updated successfully',
      data: updatedProduct
    });
  } catch (error) {
    console.error('Error updating product:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update product',
      error: error.message
    });
  }
};

// Update product with media uploads
const updateProductWithMedia = async (req, res) => {
  try {
    const {
      Product,
      Category,
      Collection,
      ProductImage,
      ProductVideo,
      ProductVariant,
      RingTypes,
      StoneShapes,
      StoneTypes,
      ProductMetals,
      ProductRingTypes,
      ProductStoneShapes,
      ProductMetalsJunction
    } = getModelInstance();

    const { id } = req.params;

    const product = await Product.findByPk(id);
    if (!product) {
      return res.status(404).json({
        success: false,
        message: 'Product not found'
      });
    }

    // Parse form data
    const {
      name,
      description,
      short_description,
      base_price,
      sale_price,
      currency,
      category_id,
      collection_id,
      ring_type_ids,
      gemstone_ids,
      metal_ids,
      is_active,
      is_featured,
      in_stock,
      stock_quantity,
      weight,
      dimensions,
      care_instructions,
      warranty_info,
      meta_title,
      meta_description,
      nivoda_options_config
    } = req.body;

    // Update slug if name changed
    let updateData = { ...req.body };
    if (name && name !== product.name) {
      updateData.slug = await generateUniqueSlug(name, Product);
    }

    // Convert empty strings to null for numeric fields
    if (updateData.sale_price === '') {
      updateData.sale_price = null;
    }
    if (updateData.base_price === '') {
      updateData.base_price = null;
    }
    if (updateData.stock_quantity === '') {
      updateData.stock_quantity = null;
    }
    if (updateData.weight === '') {
      updateData.weight = null;
    }
    if (updateData.collection_id === '') {
      updateData.collection_id = null;
    }

    // Handle Made on Request fields
    if (updateData.is_made_on_request === false || updateData.is_made_on_request === 'false') {
      updateData.is_made_on_request = false;
      updateData.made_on_request_lead_time = null;
      updateData.made_on_request_message = null;
    }
    if (updateData.made_on_request_message === '') {
      updateData.made_on_request_message = null;
    }

    if (nivoda_options_config) {
      updateData.nivoda_options_config = parseNivodaConfig(nivoda_options_config);
    }

    // Update basic product info
    await product.update(updateData);

    // Process uploaded files if any
    if (req.files?.length) {
      const imageOffset = (await ProductImage.max('sort_order', { where: { product_id: product.id } }) ?? -1) + 1;
      const videoOffset = (await ProductVideo.max('sort_order', { where: { product_id: product.id } }) ?? -1) + 1;
      await processUploadedFiles({
        req, files: req.files, productId: product.id, productName: product.name,
        ProductImage, ProductVideo, imageOffset, videoOffset, firstIsMain: false,
      });
    }

    // Fetch updated product with relationships
    const updatedProduct = await Product.findByPk(id, {
      include: [
        { model: Category, as: 'category' },
        { model: Collection, as: 'collection', required: false },
        { model: ProductImage, as: 'images', order: [['sort_order', 'ASC']] },
        { model: ProductVideo, as: 'videos', order: [['sort_order', 'ASC']] },
        { model: ProductVariant, as: 'variants' },
        { model: RingTypes, as: 'ringTypes' },
        { model: StoneShapes, as: 'stoneShapes' },
        { model: StoneTypes, as: 'gemstones', required: false },
        { model: ProductMetals, as: 'metals' }
      ]
    });

    res.json({
      success: true,
      message: 'Product updated successfully with media',
      data: updatedProduct
    });
  } catch (error) {
    console.error('Error updating product with media:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update product with media',
      error: error.message
    });
  }
};

// Delete a single product image (DB row). Does not remove the physical file.
const deleteProductImage = async (req, res) => {
  try {
    const { ProductImage } = getModelInstance();
    const { id, imageId } = req.params;
    const img = await ProductImage.findOne({ where: { id: imageId, product_id: id } });
    if (!img) return res.status(404).json({ success: false, message: 'Image not found for this product' });
    await img.destroy();
    return res.json({ success: true, message: 'Image deleted', data: { id: imageId } });
  } catch (error) {
    console.error('Error deleting product image:', error);
    return res.status(500).json({ success: false, message: 'Failed to delete image', error: error.message });
  }
};

// Delete a single product video (DB row). Does not remove the physical file.
const deleteProductVideo = async (req, res) => {
  try {
    const { ProductVideo } = getModelInstance();
    const { id, videoId } = req.params;
    const vid = await ProductVideo.findOne({ where: { id: videoId, product_id: id } });
    if (!vid) return res.status(404).json({ success: false, message: 'Video not found for this product' });
    await vid.destroy();
    return res.json({ success: true, message: 'Video deleted', data: { id: videoId } });
  } catch (error) {
    console.error('Error deleting product video:', error);
    return res.status(500).json({ success: false, message: 'Failed to delete video', error: error.message });
  }
};

// Patch a single product video's metadata (video_type, title, sort_order, metal_id).
const patchProductVideo = async (req, res) => {
  try {
    const { ProductVideo } = getModelInstance();
    const { id, videoId } = req.params;
    const vid = await ProductVideo.findOne({ where: { id: videoId, product_id: id } });
    if (!vid) return res.status(404).json({ success: false, message: 'Video not found for this product' });
    if ('video_type' in req.body && !['live', 'cad_render'].includes(req.body.video_type)) {
      return res.status(400).json({ success: false, message: "video_type must be 'live' or 'cad_render'" });
    }
    const allowed = ['video_type', 'title', 'description', 'sort_order', 'metal_id'];
    const patch = {};
    for (const k of allowed) if (k in req.body) patch[k] = req.body[k];
    await vid.update(patch);
    return res.json({ success: true, message: 'Video updated', data: { id: videoId, ...patch } });
  } catch (error) {
    console.error('Error patching product video:', error);
    return res.status(500).json({ success: false, message: 'Failed to update video', error: error.message });
  }
};

// Patch a single product image's metadata (metal_id, sort_order, is_primary, alt_text, diamond size, gemstone).
const patchProductImage = async (req, res) => {
  try {
    const { ProductImage, ProductDiamondSizes } = getModelInstance();
    const { id, imageId } = req.params;
    const img = await ProductImage.findOne({ where: { id: imageId, product_id: id } });
    if (!img) return res.status(404).json({ success: false, message: 'Image not found for this product' });
    // A diamond size can only be one this product offers.
    if (req.body.diamond_size_id && ProductDiamondSizes) {
      const offered = await ProductDiamondSizes.findOne({ where: { product_id: id, diamond_size_id: req.body.diamond_size_id } });
      if (!offered) return res.status(400).json({ success: false, message: 'This product does not offer that diamond size' });
    }
    const allowed = ['metal_id', 'sort_order', 'is_primary', 'alt_text', 'is_metal_preview', 'diamond_size_id', 'is_diamond_size_preview', 'gemstone_type'];
    // A gemstone tag is free text matched to the variants' gemstone_type; blank clears it.
    if ('gemstone_type' in req.body) req.body.gemstone_type = String(req.body.gemstone_type || '').trim().slice(0, 40) || null;
    const patch = {};
    for (const k of allowed) if (k in req.body) patch[k] = req.body[k];
    await img.update(patch);
    return res.json({ success: true, message: 'Image updated', data: { id: imageId, ...patch } });
  } catch (error) {
    console.error('Error patching product image:', error);
    return res.status(500).json({ success: false, message: 'Failed to update image', error: error.message });
  }
};

// Delete product
const deleteProduct = async (req, res) => {
  try {
    const { Product } = getModelInstance();
    const { id } = req.params;

    const product = await Product.findByPk(id);
    if (!product) {
      return res.status(404).json({
        success: false,
        message: 'Product not found'
      });
    }

    await product.destroy();

    res.json({
      success: true,
      message: 'Product deleted successfully'
    });
  } catch (error) {
    console.error('Error deleting product:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete product',
      error: error.message
    });
  }
};

// Toggle product status
const toggleProductStatus = async (req, res) => {
  try {
    const { Product } = getModelInstance();
    const { id } = req.params;

    const product = await Product.findByPk(id);
    if (!product) {
      return res.status(404).json({
        success: false,
        message: 'Product not found'
      });
    }

    await product.update({ is_active: !product.is_active });

    res.json({
      success: true,
      message: `Product ${product.is_active ? 'activated' : 'deactivated'} successfully`,
      data: { is_active: product.is_active }
    });
  } catch (error) {
    console.error('Error toggling product status:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to toggle product status',
      error: error.message
    });
  }
};

// Toggle featured status
const toggleFeaturedStatus = async (req, res) => {
  try {
    const { Product } = getModelInstance();
    const { id } = req.params;

    const product = await Product.findByPk(id);
    if (!product) {
      return res.status(404).json({
        success: false,
        message: 'Product not found'
      });
    }

    await product.update({ is_featured: !product.is_featured });

    res.json({
      success: true,
      message: `Product ${product.is_featured ? 'featured' : 'unfeatured'} successfully`,
      data: { is_featured: product.is_featured }
    });
  } catch (error) {
    console.error('Error toggling featured status:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to toggle featured status',
      error: error.message
    });
  }
};

// Get product categories and collections for dropdowns
const getProductOptions = async (req, res) => {
  try {
    const { Category, Collection, ProductMetals, ProductSizes, RingTypes, StoneShapes, StoneTypes, DiamondSizes } = getModelInstance();

    const [categories, collections, metals, sizes, ringTypes, stoneShapes, stoneTypes, diamondSizes] = await Promise.all([
      Category.findAll({
        where: { is_active: true },
        attributes: ['id', 'name', 'slug'],
        order: [['name', 'ASC']]
      }),
      Collection.findAll({
        where: { is_active: true },
        attributes: ['id', 'name', 'slug'],
        order: [['name', 'ASC']]
      }),
      ProductMetals.findAll({
        where: { is_active: true },
        attributes: ['id', 'name', 'color_code', 'price_multiplier'],
        order: [['sort_order', 'ASC'], ['name', 'ASC']]
      }),
      ProductSizes.findAll({
        where: { is_active: true },
        include: [
          {
            model: Category,
            as: 'category',
            attributes: ['id', 'name']
          }
        ],
        attributes: ['id', 'size_name', 'size_value', 'category_id'],
        order: [['sort_order', 'ASC']]
      }),
      RingTypes.findAll({
        where: { is_active: true },
        attributes: ['id', 'name', 'slug', 'description'],
        order: [['sort_order', 'ASC'], ['name', 'ASC']]
      }),
      StoneShapes.findAll({
        where: { is_active: true },
        attributes: ['id', 'name', 'slug', 'description'],
        order: [['sort_order', 'ASC'], ['name', 'ASC']]
      }),
      StoneTypes.findAll({
        where: { is_active: true },
        attributes: ['id', 'name', 'slug', 'description'],
        order: [['sort_order', 'ASC'], ['name', 'ASC']]
      }),
      DiamondSizes ? DiamondSizes.findAll({
        where: { is_active: true },
        attributes: ['id', 'name', 'display_name', 'description', 'sort_order'],
        order: [['sort_order', 'ASC'], ['name', 'ASC']]
      }) : Promise.resolve([])
    ]);

    res.json({
      success: true,
      data: {
        categories,
        collections,
        metals,
        sizes,
        ringTypes,
        stoneShapes,
        stoneTypes,
        diamondSizes
      }
    });
  } catch (error) {
    console.error('Error fetching product options:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch product options',
      error: error.message
    });
  }
};

// Bulk actions
const bulkUpdateProducts = async (req, res) => {
  try {
    const { Product } = getModelInstance();
    const { productIds, action, value } = req.body;

    if (!productIds || !productIds.length || !action) {
      return res.status(400).json({
        success: false,
        message: 'Product IDs and action are required'
      });
    }

    let updateData = {};

    switch (action) {
      case 'activate':
        updateData.is_active = true;
        break;
      case 'deactivate':
        updateData.is_active = false;
        break;
      case 'feature':
        updateData.is_featured = true;
        break;
      case 'unfeature':
        updateData.is_featured = false;
        break;
      case 'set_category':
        updateData.category_id = value;
        break;
      case 'set_collection':
        updateData.collection_id = value;
        break;
      default:
        return res.status(400).json({
          success: false,
          message: 'Invalid action'
        });
    }

    await Product.update(updateData, {
      where: { id: { [Op.in]: productIds } }
    });

    res.json({
      success: true,
      message: `Successfully updated ${productIds.length} products`
    });
  } catch (error) {
    console.error('Error bulk updating products:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to bulk update products',
      error: error.message
    });
  }
};

// Create new product with file uploads
const createProductWithMedia = async (req, res) => {
  try {
    console.log('DEBUG createProductWithMedia: Request received');
    console.log('DEBUG: Request body keys:', Object.keys(req.body));
    console.log('DEBUG: Files count:', req.files ? req.files.length : 0);
    console.log('DEBUG: name from body:', req.body.name);
    console.log('DEBUG: base_price from body:', req.body.base_price);
    console.log('DEBUG: category_id from body:', req.body.category_id);

    const {
      Product,
      Category,
      Collection,
      ProductImage,
      ProductVideo,
      ProductVariant,
      RingTypes,
      StoneShapes,
      StoneTypes,
      ProductMetals,
      ProductRingTypes,
      ProductStoneShapes,
      ProductMetalsJunction,
      DiamondSizes,
      ProductDiamondSizes
    } = getModelInstance();

    // Parse form data
    let {
      name,
      description,
      short_description,
      sku: providedSku,
      base_price,
      sale_price,
      currency = 'GBP',
      category_id,
      collection_id,
      ring_type_ids,
      stone_shape_ids,
      stone_type_id,
      metal_ids,
      diamond_size_ids,
      jewelry_sub_type_id,
      is_active = true,
      is_featured = false,
      in_stock = true,
      stock_quantity = 0,
      weight,
      dimensions,
      care_instructions,
      warranty_info,
      meta_title,
      meta_description,
      nivoda_options_config
    } = req.body;

    // Convert empty strings to null for numeric fields
    if (sale_price === '') {
      sale_price = null;
    }
    if (stock_quantity === '') {
      stock_quantity = null;
    }
    if (weight === '') {
      weight = null;
    }
    if (collection_id === '') {
      collection_id = null;
    }
    if (stone_type_id === '') {
      stone_type_id = null;
    }
    if (jewelry_sub_type_id === '') {
      jewelry_sub_type_id = null;
    }

    // Parse array fields that come as JSON strings
    const parsedRingTypeIds = ring_type_ids ? JSON.parse(ring_type_ids) : [];
    const parsedStoneShapeIds = stone_shape_ids ? JSON.parse(stone_shape_ids) : [];
    const parsedMetalIds = metal_ids ? JSON.parse(metal_ids) : [];
    const parsedDiamondSizeIds = diamond_size_ids ? JSON.parse(diamond_size_ids) : [];

    // Validation
    if (!name || !category_id) {
      return res.status(400).json({
        success: false,
        message: 'Name and category are required'
      });
    }

    // Get category for SKU generation
    const category = await Category.findByPk(category_id);
    if (!category) {
      return res.status(400).json({
        success: false,
        message: 'Invalid category ID'
      });
    }

    // Generate unique slug and use provided SKU or generate one
    const slug = await generateUniqueSlug(name, Product);
    const sku = providedSku && providedSku.trim() !== '' ? providedSku.trim() : generateSKU(name, category.slug);

    // Prepare Nivoda options configuration if provided and validate
    let processedNivodaConfig = null;
    if (nivoda_options_config) {
      processedNivodaConfig = typeof nivoda_options_config === 'string'
        ? JSON.parse(nivoda_options_config)
        : nivoda_options_config;
      // Sanitize invalid options
      processedNivodaConfig = validateNivodaOptions(processedNivodaConfig);
    }

    // Create product
    const product = await Product.create({
      name,
      slug,
      description,
      short_description,
      sku,
      base_price,
      sale_price,
      currency,
      category_id,
      collection_id: collection_id || null,
      jewelry_sub_type_id: jewelry_sub_type_id || null,
      is_active,
      is_featured,
      in_stock,
      stock_quantity,
      weight,
      dimensions,
      care_instructions,
      warranty_info,
      meta_title: meta_title || name,
      meta_description: meta_description || short_description,
      nivoda_options_config: processedNivodaConfig
    });

    // Process uploaded files
    const promises = [];
    await processUploadedFiles({
      req, files: req.files, productId: product.id, productName: name,
      ProductImage, ProductVideo, firstIsMain: true,
    });

    // Create many-to-many relationships
    if (parsedRingTypeIds.length > 0) {
      parsedRingTypeIds.forEach(ringTypeId => {
        promises.push(
          ProductRingTypes.create({
            product_id: product.id,
            ring_type_id: ringTypeId
          })
        );
      });
    }

    if (parsedStoneShapeIds.length > 0) {
      parsedStoneShapeIds.forEach(stoneShapeId => {
        promises.push(
          ProductStoneShapes.create({
            product_id: product.id,
            stone_shape_id: stoneShapeId
          })
        );
      });
    }

    if (parsedMetalIds.length > 0) {
      parsedMetalIds.forEach(metalId => {
        promises.push(
          ProductMetalsJunction.create({
            product_id: product.id,
            metal_id: metalId
          })
        );
      });
    }

    // Diamond size relationships (for Engagement Rings)
    if (parsedDiamondSizeIds.length > 0 && ProductDiamondSizes) {
      parsedDiamondSizeIds.forEach(diamondSizeId => {
        promises.push(
          ProductDiamondSizes.create({
            product_id: product.id,
            diamond_size_id: diamondSizeId
          })
        );
      });
    }

    // Stone type (gemstone) — single selection stored via junction
    if (stone_type_id) {
      promises.push(
        ProductStoneTypes.create({
          product_id: product.id,
          stone_type_id
        }).catch(() => {}) // ignore duplicate
      );
    }

    // Execute all promises
    await Promise.all(promises);

    // Fetch the complete product with relationships
    const createdProduct = await Product.findByPk(product.id, {
      include: [
        { model: Category, as: 'category' },
        { model: Collection, as: 'collection', required: false },
        { model: ProductImage, as: 'images' },
        { model: ProductVideo, as: 'videos' },
        { model: ProductVariant, as: 'variants' },
        { model: RingTypes, as: 'ringTypes' },
        { model: StoneShapes, as: 'stoneShapes' },
        { model: StoneTypes, as: 'gemstones', through: { attributes: [] }, required: false },
        { model: ProductMetals, as: 'metals' },
        { model: DiamondSizes, as: 'diamondSizes', required: false }
      ]
    });

    res.status(201).json({
      success: true,
      message: 'Product created successfully with media',
      data: createdProduct
    });
  } catch (error) {
    console.error('Error creating product with media:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create product with media',
      error: error.message
    });
  }
};

// Bulk price adjustment by percentage
const bulkPriceAdjust = async (req, res) => {
  try {
    const { Product } = getModelInstance();
    const { percentage, scope, category_id, jewelry_sub_type_id } = req.body;

    const pct = parseFloat(percentage);
    if (isNaN(pct) || pct === 0) {
      return res.status(400).json({ success: false, message: 'Valid non-zero percentage required' });
    }

    const where = {};
    if (scope === 'category' && category_id)         where.category_id = category_id;
    if (scope === 'engagement' && jewelry_sub_type_id) where.jewelry_sub_type_id = jewelry_sub_type_id;

    // Fetch matching products
    const products = await Product.findAll({ where, attributes: ['id', 'base_price', 'sale_price'] });
    if (!products.length) {
      return res.status(404).json({ success: false, message: 'No products matched the scope' });
    }

    const multiplier = 1 + pct / 100;
    let updated = 0;

    for (const p of products) {
      const newBase = parseFloat((parseFloat(p.base_price) * multiplier).toFixed(2));
      const updateData = { base_price: newBase, updated_at: new Date() };
      if (p.sale_price) {
        updateData.sale_price = parseFloat((parseFloat(p.sale_price) * multiplier).toFixed(2));
      }
      await p.update(updateData);
      updated++;
    }

    return res.json({
      success: true,
      message: `${pct > 0 ? 'Increased' : 'Decreased'} prices by ${Math.abs(pct)}% for ${updated} product${updated !== 1 ? 's' : ''}`,
      updated_count: updated,
      percentage: pct,
    });
  } catch (error) {
    console.error('Bulk price adjust error:', error);
    return res.status(500).json({ success: false, message: 'Failed to adjust prices', error: error.message });
  }
};

// Bulk activate/deactivate ALL products in a category (ignores pagination)
const bulkCategoryStatus = async (req, res) => {
  try {
    const { Product } = getModelInstance();
    const { category_id, is_active } = req.body;

    if (!category_id || typeof is_active !== 'boolean') {
      return res.status(400).json({
        success: false,
        message: 'category_id and is_active (boolean) are required'
      });
    }

    const [count] = await Product.update(
      { is_active },
      { where: { category_id } }
    );

    res.json({
      success: true,
      message: `${count} products ${is_active ? 'activated' : 'deactivated'}`
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to update category products' });
  }
};

// Replace a product's priced options (e.g. bespoke bracelet metal × stone).
// Body: { variants: [{ sku, variant_name, metal_type, gemstone_type, price }] }.
// Matched by sku; options no longer listed are deactivated, never deleted, so past
// orders that reference them stay intact. base_price becomes the lowest option price.
const replaceProductVariants = async (req, res) => {
  try {
    const { Product, ProductVariant } = getModelInstance();
    const product = await Product.findByPk(req.params.id);
    if (!product) return res.status(404).json({ success: false, message: 'Product not found' });

    const list = Array.isArray(req.body?.variants) ? req.body.variants : null;
    if (!list || !list.length) return res.status(400).json({ success: false, message: 'variants must be a non-empty array' });
    for (const v of list) {
      const price = Number(v.price);
      if (!v.sku || !v.variant_name || !v.metal_type || !(price > 0)) {
        return res.status(400).json({ success: false, message: `Invalid variant: ${JSON.stringify(v)}` });
      }
    }

    const keep = new Set();
    for (const v of list) {
      const data = {
        product_id: product.id, sku: String(v.sku), variant_name: String(v.variant_name),
        metal_type: String(v.metal_type), gemstone_type: v.gemstone_type ? String(v.gemstone_type) : null,
        price: Number(v.price), price_adjustment: 0, is_active: true,
      };
      const existing = await ProductVariant.findOne({ where: { sku: data.sku } });
      if (existing && existing.product_id !== product.id) {
        return res.status(409).json({ success: false, message: `SKU ${data.sku} belongs to another product` });
      }
      const row = existing ? await existing.update(data) : await ProductVariant.create(data);
      keep.add(row.id);
    }
    const all = await ProductVariant.findAll({ where: { product_id: product.id } });
    for (const v of all) if (!keep.has(v.id) && v.is_active) await v.update({ is_active: false });

    await product.update({ base_price: Math.min(...list.map(v => Number(v.price))) });
    const variants = await ProductVariant.findAll({ where: { product_id: product.id, is_active: true }, order: [['price', 'ASC']] });
    return res.json({ success: true, data: { base_price: product.base_price, variants } });
  } catch (error) {
    console.error('Error replacing product variants:', error);
    return res.status(500).json({ success: false, message: 'Failed to update variants', error: error.message });
  }
};

module.exports = {
  getProducts,
  replaceProductVariants,
  getProductById,
  createProduct,
  createProductWithMedia,
  updateProduct,
  updateProductWithMedia,
  deleteProductImage,
  deleteProductVideo,
  patchProductVideo,
  patchProductImage,
  deleteProduct,
  toggleProductStatus,
  toggleFeaturedStatus,
  getProductOptions,
  bulkUpdateProducts,
  bulkPriceAdjust,
  bulkCategoryStatus,
};