const { Op, literal } = require('sequelize');
const { getModels } = require('../models');
const { asyncHandler } = require('../middleware/errorHandler');
const { logger } = require('../config/database');

// Helper function to get models
const getModelInstance = () => {
  const models = getModels();
  if (!models.Category || !models.Collection || !models.Product || !models.ProductImage || !models.ProductVariant || !models.ProductMetals || !models.ProductSizes || !models.RingTypes) {
    throw new Error('Models not initialized properly');
  }
  return models;
};

const getAllProducts = asyncHandler(async (req, res) => {
  try {
    const models = getModelInstance();
    const { Category, Collection, Product, ProductImage, ProductVariant, RingTypes, ProductMetals, StoneTypes, JewelrySubType, DiamondSizes } = models;

    // Debug logging
    if (!JewelrySubType) {
      logger.warn('JewelrySubType model not available');
    }
    if (!StoneTypes) {
      logger.warn('StoneTypes model not available');
    }
  const {
    category,
    collection,
    price_min,
    price_max,
    metal,
    gemstone,
    featured,
    in_stock,
    live_stock,
    jewelrySubType,
    diamondSize,
    search,
    sort = 'created_at',
    order = 'desc',
    page = 1,
    limit = 24
  } = req.query;

  const offset = (page - 1) * limit;
  const whereClause = { is_active: true };

  // Search filter (name or SKU)
  if (search) {
    whereClause[Op.or] = [
      { name: { [Op.iLike]: `%${search}%` } },
      { sku: { [Op.iLike]: `%${search}%` } }
    ];
  }
  const include = [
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
      separate: true,
      order: [['sort_order', 'ASC']]
    },
    {
      model: ProductVariant,
      as: 'variants',
      attributes: ['id', 'sku', 'variant_name', 'price_adjustment', 'metal_type', 'size', 'stock_quantity', 'price', 'carat_weight', 'mm_width', 'metal_id', 'ai_description'],
      where: { is_active: true },
      required: false
    },
    {
      model: RingTypes,
      as: 'ringTypes',
      attributes: ['id', 'name', 'slug'],
      through: { attributes: [] },
      required: false
    },
    {
      model: ProductMetals,
      as: 'metals',
      attributes: ['id', 'name', 'color_code'],
      through: { attributes: ['mount_price'] },
      required: false
    }
  ];

  // Add JewelrySubType include if model is available
  if (JewelrySubType) {
    include.push({
      model: JewelrySubType,
      as: 'jewelrySubType',
      attributes: ['id', 'name', 'slug'],
      required: false
    });
  }

  // Add StoneTypes (gemstones) include if model is available
  if (StoneTypes) {
    include.push({
      model: StoneTypes,
      as: 'gemstones',
      attributes: ['id', 'name'],
      through: { attributes: [] },
      required: false
    });
  }

  // Add DiamondSizes include if model is available
  if (DiamondSizes) {
    include.push({
      model: DiamondSizes,
      as: 'diamondSizes',
      attributes: ['id', 'name', 'display_name'],
      through: { attributes: [] },
      required: false
    });
  }

  // Category filter — include products from child categories too
  if (category) {
    const catRow = await Category.findOne({ where: { slug: category, is_active: true }, attributes: ['id'] });
    if (catRow) {
      const children = await Category.findAll({ where: { parent_id: catRow.id, is_active: true }, attributes: ['id'] });
      const categoryIds = [catRow.id, ...children.map(c => c.id)];
      whereClause.category_id = { [Op.in]: categoryIds };
    } else {
      // slug not found — force empty result
      whereClause.category_id = null;
    }
    include[0].required = false;
  }

  // Collection filter
  if (collection) {
    include[1].where = { slug: collection };
    include[1].required = true;
  }

  // Jewelry Sub Type filter (engagement/wedding)
  if (jewelrySubType && JewelrySubType) {
    const jewelrySubTypeIndex = include.findIndex(inc => inc.model === JewelrySubType);
    if (jewelrySubTypeIndex !== -1) {
      include[jewelrySubTypeIndex].where = { slug: jewelrySubType };
      include[jewelrySubTypeIndex].required = true;
    }
  }

  // Diamond Size filter (for Engagement Rings)
  if (diamondSize && DiamondSizes) {
    const diamondSizeIndex = include.findIndex(inc => inc.model === DiamondSizes);
    if (diamondSizeIndex !== -1) {
      include[diamondSizeIndex].where = { name: diamondSize };
      include[diamondSizeIndex].required = true;
    }
  }

  // Price filters
  if (price_min || price_max) {
    if (price_min) whereClause.base_price = { [Op.gte]: price_min };
    if (price_max) {
      whereClause.base_price = {
        ...whereClause.base_price,
        [Op.lte]: price_max
      };
    }
  }

  // Other filters
  if (featured !== undefined) whereClause.is_featured = featured === 'true';
  if (in_stock !== undefined) whereClause.in_stock = in_stock === 'true';
  if (live_stock !== undefined) whereClause.is_live_stock = live_stock === 'true';

  // Metal filter — via metals junction table
  if (metal) {
    const metalsIdx = include.findIndex(inc => inc.model === ProductMetals);
    if (metalsIdx !== -1) {
      include[metalsIdx].where = { name: { [Op.iLike]: `%${metal}%` } };
      include[metalsIdx].required = true;
    }
  }

  // Ring type filter — via ringTypes junction table
  if (req.query.ringType) {
    const ringTypesIdx = include.findIndex(inc => inc.as === 'ringTypes');
    if (ringTypesIdx !== -1) {
      include[ringTypesIdx].where = { name: { [Op.iLike]: `%${req.query.ringType}%` } };
      include[ringTypesIdx].required = true;
    }
  }

  // Gemstone filter (through gemstones junction)
  if (gemstone && models.StoneTypes) {
    const gemstoneIdx = include.findIndex(inc => inc.as === 'gemstones');
    if (gemstoneIdx !== -1) {
      include[gemstoneIdx].where = { name: { [Op.iLike]: `%${gemstone}%` } };
      include[gemstoneIdx].required = true;
    }
  }

  // Sorting
  const orderBy = [];
  if (sort === 'price') {
    orderBy.push(['base_price', order.toUpperCase()], ['slug', 'ASC']);
  } else if (sort === 'name') {
    orderBy.push(['name', order.toUpperCase()]);
  } else if (sort === 'featured') {
    orderBy.push(['is_featured', 'DESC'], ['sort_order', 'ASC'], ['slug', 'ASC']);
  } else if (sort === 'sort_order') {
    orderBy.push(['sort_order', order.toUpperCase()], ['slug', 'ASC']);
  } else if (sort === 'updated_at') {
    orderBy.push(['updated_at', order.toUpperCase()], ['sort_order', 'ASC'], ['slug', 'ASC']);
  } else {
    orderBy.push(['created_at', order.toUpperCase()], ['sort_order', 'ASC'], ['slug', 'ASC']);
  }

  // Products with images always rank above image-less ones; the chosen sort
  // then applies within each group.
  orderBy.unshift([
    literal('(EXISTS (SELECT 1 FROM product_images pi WHERE pi.product_id = "Product"."id"))'),
    'DESC'
  ]);

  const { count, rows: products } = await Product.findAndCountAll({
    where: whereClause,
    include,
    order: orderBy,
    limit: parseInt(limit),
    offset,
    distinct: true
  });

  // Transform response to match frontend expectations
  const transformedProducts = products.map(product => {
    const images = product.images || [];
    const primaryImage = images.find(img => img.is_primary) || images[0];
    const currentPrice = product.sale_price || product.base_price;

    return {
      id: product.id,
      name: product.name || '',
      slug: product.slug || '',
      sku: product.sku || '',
      price: currentPrice ? `£${parseFloat(currentPrice).toLocaleString()}` : '£0',
      base_price: product.base_price ? parseFloat(product.base_price) : 0,
      sale_price: product.sale_price ? parseFloat(product.sale_price) : null,
      currency: product.currency || 'GBP',
      description: product.short_description || product.description || '',
      category: product.category || null,
      collection: product.collection || null,
      ringTypes: product.ringTypes || [],
      primary_metal: product.metals && product.metals.length > 0 ? product.metals[0] : null,
      available_metals: product.metals && product.metals.length > 0 ? product.metals : [],
      gemstones: product.gemstones || [],
      is_featured: product.is_featured || false,
      in_stock: product.in_stock || false,
      is_live_stock: product.is_live_stock || false,
      image: primaryImage ? {
        url: primaryImage.image_url || '',
        alt: primaryImage.alt_text || product.name || ''
      } : null,
      images: images.map(img => ({
        id: img.id || '',
        url: img.image_url || '',
        alt: img.alt_text || '',
        is_primary: img.is_primary || false,
        is_metal_preview: img.is_metal_preview || false,
        metal_id: img.metal_id || null,
        diamond_size_id: img.diamond_size_id || null,
        is_diamond_size_preview: img.is_diamond_size_preview || false,
        gemstone_type: img.gemstone_type || null
      })),
      diamondSizes: product.diamondSizes || [],
      variants: product.variants || [],
      created_at: product.created_at
    };
  });

  const totalPages = Math.ceil(count / limit);

  res.json({
    success: true,
    data: {
      products: transformedProducts,
      pagination: {
        current_page: parseInt(page),
        per_page: parseInt(limit),
        total_items: count,
        total_pages: totalPages,
        has_next: page < totalPages,
        has_prev: page > 1
      }
    }
  });

  } catch (error) {
    logger.error('Error in getAllProducts:', error);
    logger.error('Error stack:', error.stack);
    logger.error('Query params:', req.query);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch products',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error',
      details: process.env.NODE_ENV === 'development' ? error.stack : undefined
    });
  }
});

const getProductBySlug = asyncHandler(async (req, res) => {
  const models = getModelInstance();
  const { Category, Collection, Product, ProductImage, ProductVideo, ProductVariant, ProductMetals, ProductSizes, RingTypes, DiamondSizes, StoneShapes, ProductPricingConfig } = models;
  const { slug } = req.params;

  const product = await Product.findOne({
    where: { slug, is_active: true },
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
        separate: true,
        order: [['sort_order', 'ASC']]
      },
      {
        model: ProductVideo,
        as: 'videos',
        attributes: ['id', 'video_url', 'video_type', 'title', 'description', 'sort_order', 'metal_id'],
        separate: true,
        order: [['sort_order', 'ASC']]
      },
      {
        model: ProductVariant,
        as: 'variants',
        attributes: ['id', 'sku', 'variant_name', 'price', 'price_adjustment', 'metal_type', 'metal_id', 'metal_color', 'size', 'mm_width', 'carat_weight', 'ai_description', 'gemstone_type', 'gemstone_carat', 'stock_quantity'],
        where: { is_active: true },
        required: false
      },
      {
        model: ProductMetals,
        as: 'metals',
        attributes: ['id', 'name', 'color_code'],
        required: false
      },
      {
        model: RingTypes,
        as: 'ringTypes',
        attributes: ['id', 'name', 'slug'],
        through: { attributes: [] },
        required: false
      },
      {
        model: DiamondSizes,
        as: 'diamondSizes',
        attributes: ['id', 'name', 'display_name', 'sort_order'],
        through: { attributes: ['video_url'] },
        required: false
      },
      ...(StoneShapes ? [{
        model: StoneShapes,
        as: 'stoneShapes',
        attributes: ['id', 'name', 'slug'],
        through: { attributes: [] },
        required: false
      }] : []),
      ...(ProductPricingConfig ? [{
        model: ProductPricingConfig,
        as: 'pricingConfig',
        required: false,
        attributes: ['price_overrides'],
      }] : []),
    ]
  });

  if (!product) {
    return res.status(404).json({
      success: false,
      message: 'Product not found'
    });
  }

  // Get available sizes
  // Note: metals are already fetched through the product's many-to-many relationship

  const availableSizes = await ProductSizes.findAll({
    where: {
      category_id: product.category_id,
      is_active: true
    },
    order: [['sort_order', 'ASC']],
    attributes: ['id', 'size_name', 'size_value']
  });

  // Get recommended products (same category first, then any category if not enough)
  let recommendedProducts = await Product.findAll({
    where: {
      category_id: product.category_id,
      id: { [Op.ne]: product.id },
      is_active: true
    },
    include: [
      {
        model: ProductImage,
        as: 'images',
        attributes: ['image_url', 'alt_text'],
        where: { is_primary: true },
        required: false
      }
    ],
    limit: 6,
    attributes: ['id', 'name', 'slug', 'base_price', 'sale_price', 'currency']
  });

  // If not enough products in same category, get random products from other categories
  if (recommendedProducts.length < 6) {
    const existingIds = [product.id, ...recommendedProducts.map(p => p.id)];
    const additionalProducts = await Product.findAll({
      where: {
        id: { [Op.notIn]: existingIds },
        is_active: true
      },
      include: [
        {
          model: ProductImage,
          as: 'images',
          attributes: ['image_url', 'alt_text'],
          where: { is_primary: true },
          required: false
        }
      ],
      limit: 6 - recommendedProducts.length,
      order: [['id', 'DESC']], // Show newest products
      attributes: ['id', 'name', 'slug', 'base_price', 'sale_price', 'currency']
    });

    recommendedProducts = [...recommendedProducts, ...additionalProducts];
  }

  // Remove duplicates based on product ID
  const uniqueRecommendedProducts = recommendedProducts.filter((product, index, self) =>
    index === self.findIndex(p => p.id === product.id)
  );

  const currentPrice = product.sale_price || product.base_price;

  // Combine images and videos into a single media array
  const mediaItems = [];

  // Add images first (maintaining their original sort order)
  product.images.forEach(img => {
    mediaItems.push({
      id: img.id,
      url: img.image_url,
      alt: img.alt_text || product.name,
      is_primary: img.is_primary,
      is_metal_preview: img.is_metal_preview || false,
      type: 'image',
      sort_order: img.sort_order,
      metal_id: img.metal_id || null,
      diamond_size_id: img.diamond_size_id || null,
      is_diamond_size_preview: img.is_diamond_size_preview || false,
      gemstone_type: img.gemstone_type || null
    });
  });

  // Map each per-size film (stored on the product_diamond_sizes junction) to its
  // diamond_size_id, so a video can be shown only when its size is selected.
  const videoUrlToSize = {};
  (product.diamondSizes || []).forEach(ds => {
    const vUrl = ds.ProductDiamondSizes && ds.ProductDiamondSizes.video_url;
    if (vUrl) videoUrlToSize[vUrl] = ds.id;
  });

  // Add videos after images (with their sort order). A video tied to a diamond
  // size (via the junction video_url) carries that diamond_size_id so the gallery
  // shows only the film for the selected size; untagged films always show.
  product.videos.forEach(video => {
    mediaItems.push({
      id: video.id,
      url: video.video_url,
      alt: video.title || product.name,
      is_primary: false,
      type: 'video',
      video_type: video.video_type || 'live', // 'live' | 'cad_render'
      sort_order: video.sort_order + 1000, // Offset to place videos after images
      metal_id: video.metal_id || null,
      diamond_size_id: videoUrlToSize[video.video_url] || null
    });
  });

  // Sort all media by sort_order
  mediaItems.sort((a, b) => a.sort_order - b.sort_order);

  const transformedProduct = {
    id: product.id,
    name: product.name,
    slug: product.slug,
    price: `£${parseFloat(currentPrice).toLocaleString()}`,
    base_price: parseFloat(product.base_price),
    sale_price: product.sale_price ? parseFloat(product.sale_price) : null,
    currency: product.currency,
    description: product.description,
    short_description: product.short_description,
    sku: product.sku,
    care_instructions: product.care_instructions,
    warranty_info: product.warranty_info,
    weight: product.weight,
    dimensions: product.dimensions,
    category: product.category,
    collection: product.collection,
    is_featured: product.is_featured,
    in_stock: product.in_stock,
    stock_quantity: product.stock_quantity,
    // Ready-to-ship flag — the PDP picks delivery/returns/workshop copy from it
    is_live_stock: product.is_live_stock || false,
    // Made on Request Fields
    is_made_on_request: product.is_made_on_request || false,
    made_on_request_lead_time: product.made_on_request_lead_time,
    made_on_request_message: product.made_on_request_message,
    // Ring Styles
    ring_styles: product.ring_styles || [],
    // Nivoda Integration Fields
    nivoda_enabled: product.nivoda_enabled,
    show_stone_type: product.show_stone_type,
    show_carat: product.show_carat,
    show_clarity: product.show_clarity,
    show_colour: product.show_colour,
    show_cut: product.show_cut,
    show_certificate: product.show_certificate,
    certificate: product.certificate,
    nivoda_options_config: product.nivoda_options_config,
    ring_price_overrides: product.pricingConfig?.price_overrides || null,
    stone_shapes: (product.stoneShapes || []).map((s) => ({ id: s.id, name: s.name, slug: s.slug })),
    images: mediaItems,
    jewelry_sub_type_id: product.jewelry_sub_type_id || null,
    variants: product.variants.map(variant => ({
      id: variant.id,
      sku: variant.sku,
      name: variant.variant_name,
      variant_name: variant.variant_name,
      price: variant.price ? parseFloat(variant.price) : null,
      price_adjustment: parseFloat(variant.price_adjustment),
      metal_type: variant.metal_type,
      metal_id: variant.metal_id,
      metal_color: variant.metal_color,
      size: variant.size,
      mm_width: variant.mm_width ? parseFloat(variant.mm_width) : null,
      carat_weight: variant.carat_weight ? parseFloat(variant.carat_weight) : null,
      ai_description: variant.ai_description || null,
      gemstone_type: variant.gemstone_type,
      gemstone_carat: variant.gemstone_carat,
      stock_quantity: variant.stock_quantity
    })),
    available_metals: (product.metals || []).map(metal => ({
      id: metal.id,
      name: metal.name,
      color: metal.color_code
    })),
    available_ring_types: (product.ringTypes || []).map(ringType => ({
      id: ringType.id,
      name: ringType.name,
      slug: ringType.slug
    })),
    available_gemstones: (product.gemstones || []).map(gemstone => ({
      id: gemstone.id,
      name: gemstone.name,
      slug: gemstone.slug
    })),
    available_sizes: availableSizes.map(size => ({
      id: size.id,
      name: size.size_name,
      value: size.size_value
    })),
    available_diamond_sizes: (product.diamondSizes || [])
      .slice()
      .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
      .map(diamondSize => ({
        id: diamondSize.id,
        name: diamondSize.name,
        display_name: diamondSize.display_name,
        sort_order: diamondSize.sort_order,
        video_url: (diamondSize.ProductDiamondSizes && diamondSize.ProductDiamondSizes.video_url) || null
      })),
    breadcrumbs: [
      {
        name: product.category.name,
        href: `/${product.category.slug}`
      },
      {
        name: product.name,
        href: `#`
      }
    ]
  };

  const transformedRecommended = uniqueRecommendedProducts.map(rec => ({
    id: rec.id,
    name: rec.name,
    slug: rec.slug,
    price: `£${parseFloat(rec.sale_price || rec.base_price).toLocaleString()}`,
    image: rec.images[0] ? rec.images[0].image_url : null
  }));

  res.json({
    success: true,
    data: {
      product: transformedProduct,
      recommended_products: transformedRecommended
    }
  });
});

const getAllCategories = asyncHandler(async (req, res) => {
  const { Category, Product } = getModelInstance();
  const categories = await Category.findAll({
    where: { is_active: true, parent_id: null }, // Only get parent categories
    order: [['sort_order', 'ASC'], ['name', 'ASC']],
    attributes: ['id', 'name', 'slug', 'description', 'image_url', 'parent_id'],
    include: [
      {
        model: Product,
        as: 'products',
        attributes: ['id'],
        where: { is_active: true },
        required: false
      },
      {
        model: Category,
        as: 'children',
        attributes: ['id', 'name', 'slug', 'description', 'image_url', 'parent_id'],
        where: { is_active: true },
        required: false,
        include: [
          {
            model: Product,
            as: 'products',
            attributes: ['id'],
            where: { is_active: true },
            required: false
          }
        ]
      }
    ]
  });

  const transformedCategories = categories.map(category => ({
    id: category.id,
    name: category.name,
    slug: category.slug,
    description: category.description,
    image_url: category.image_url,
    parent_id: category.parent_id,
    product_count: category.products.length,
    children: category.children ? category.children.map(child => ({
      id: child.id,
      name: child.name,
      slug: child.slug,
      description: child.description,
      image_url: child.image_url,
      parent_id: child.parent_id,
      product_count: child.products.length
    })) : []
  }));

  res.json({
    success: true,
    data: transformedCategories
  });
});

const getProductsByCategory = asyncHandler(async (req, res) => {
  const { Category, Product, ProductImage } = getModelInstance();
  const { categorySlug } = req.params;
  const { page = 1, limit = 12 } = req.query;

  const category = await Category.findOne({
    where: { slug: categorySlug, is_active: true }
  });

  if (!category) {
    return res.status(404).json({
      success: false,
      message: 'Category not found'
    });
  }

  // Use the existing getAllProducts logic with category filter
  req.query.category = categorySlug;
  await getAllProducts(req, res);
});

const getNavigationData = asyncHandler(async (req, res) => {
  const { RingTypes, ProductMetals, Collection, StoneTypes } = getModelInstance();

  try {
    // Fetch all navigation data in parallel
    const [ringTypes, metals, collections, stoneTypes] = await Promise.all([
      RingTypes.findAll({
        where: { is_active: true },
        order: [['sort_order', 'ASC'], ['name', 'ASC']],
        attributes: ['id', 'name', 'slug', 'description']
      }),
      ProductMetals.findAll({
        where: { is_active: true },
        order: [['sort_order', 'ASC'], ['name', 'ASC']],
        attributes: ['id', 'name', 'color_code']
      }),
      Collection.findAll({
        where: { is_active: true },
        order: [['sort_order', 'ASC'], ['name', 'ASC']],
        attributes: ['id', 'name', 'slug', 'description']
      }),
      StoneTypes.findAll({
        where: { is_active: true },
        order: [['sort_order', 'ASC'], ['name', 'ASC']],
        attributes: ['id', 'name', 'slug', 'description']
      })
    ]);

    res.json({
      success: true,
      data: {
        ring_types: ringTypes,
        metals: metals,
        eternity_rings: collections, // Using collections as eternity rings
        gemstones: stoneTypes // Stone types for gemstone navigation
      }
    });
  } catch (error) {
    logger.error('Error in getNavigationData:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch navigation data',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

/**
 * Get dynamic Nivoda price for a product based on diamond selections
 * POST /api/v1/products/:productId/nivoda-price
 */
const getNivodaPrice = asyncHandler(async (req, res) => {
  try {
    const { productId } = req.params;
    const { stoneType, carat, clarity, color, cut, shape, metalType, metalWeight } = req.body;

    logger.info(`Getting Nivoda price for product ${productId}`);

    // Get product from database
    const product = await db.Product.findByPk(productId, {
      attributes: ['id', 'name', 'sku', 'base_price', 'nivoda_enabled', 'currency']
    });

    if (!product) {
      return res.status(404).json({
        success: false,
        message: 'Product not found'
      });
    }

    // Check if Nivoda is enabled for this product
    if (!product.nivoda_enabled) {
      return res.status(400).json({
        success: false,
        message: 'Nivoda integration is not enabled for this product'
      });
    }

    // Import Nivoda service
    const nivodaService = require('../services/nivodaService');

    // Check if Nivoda is configured
    if (!nivodaService.isConfigured()) {
      return res.status(503).json({
        success: false,
        message: 'Nivoda API is not configured on the server'
      });
    }

    // Calculate price using Nivoda service
    const priceBreakdown = await nivodaService.calculateProductPrice(product, {
      stoneType: stoneType || 'natural',
      carat: parseFloat(carat) || 0.5,
      clarity: clarity || 'VS1',
      color: color || 'G',
      cut: cut || 'EX',
      shape: shape || 'round',
      metalType: metalType || 'gold',
      metalWeight: parseFloat(metalWeight) || 3
    });

    logger.info(`Nivoda price calculated: ${priceBreakdown.totalPrice} ${priceBreakdown.currency}`);

    res.json({
      success: true,
      data: {
        productId: product.id,
        productName: product.name,
        sku: product.sku,
        pricing: {
          diamondPrice: priceBreakdown.diamondPrice,
          metalCost: priceBreakdown.metalCost,
          settingMarkup: priceBreakdown.markup,
          totalPrice: priceBreakdown.totalPrice,
          currency: priceBreakdown.currency
        },
        diamond: priceBreakdown.diamond,
        selections: {
          stoneType,
          carat,
          clarity,
          color,
          cut,
          shape,
          metalType,
          metalWeight
        }
      }
    });

  } catch (error) {
    logger.error('Error in getNivodaPrice:', error);

    // Handle specific Nivoda errors
    if (error.message.includes('No matching diamonds')) {
      return res.status(404).json({
        success: false,
        message: 'No diamonds found matching your specifications. Please try different options.',
        error: process.env.NODE_ENV === 'development' ? error.message : undefined
      });
    }

    if (error.message.includes('authentication')) {
      return res.status(503).json({
        success: false,
        message: 'Unable to connect to diamond inventory service',
        error: process.env.NODE_ENV === 'development' ? error.message : undefined
      });
    }

    res.status(500).json({
      success: false,
      message: 'Failed to calculate price',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

module.exports = {
  getAllProducts,
  getProductBySlug,
  getAllCategories,
  getProductsByCategory,
  getNavigationData,
  getNivodaPrice
};