import { useEffect, useState } from "react";
import { useFetcher, useLoaderData, useNavigation, useSearchParams } from "react-router";
import { authenticate } from "../shopify.server";

// Ye teeno theme extension aur discount function se match hone chahiye
const NAMESPACE = "custom";
const UPSELL_KEY = "usell";
const PERCENT_KEY = "upsell_discount";
const TITLE_KEY = "upsell_title";
const DESCRIPTION_KEY = "upsell_description";

const FUNCTION_HANDLE = "discount-function"; // extension ka handle
const DISCOUNT_TITLE = "Upsell Offer";
const DEFAULT_PERCENT = 10;
const PAGE_SIZE = 10;

async function runQuery(admin, query, variables) {
  const response = await admin.graphql(query, { variables });
  const { data } = await response.json();
  return data;
}

/* ---------------- Loader ---------------- */

async function findDiscount(admin) {
  try {
    const data = await runQuery(
      admin,
      `#graphql
      query UpsellDiscounts {
        discountNodes(first: 100, reverse: true) {
          nodes {
            discount {
              ... on DiscountAutomaticApp {
                title
                status
              }
            }
          }
        }
      }`,
    );
    const node = data.discountNodes.nodes.find((n) => n.discount?.title === DISCOUNT_TITLE);
    return node?.discount?.status || null;
  } catch (error) {
    // write_discounts scope na ho to page band na ho
    console.error("Discount check fail:", error);
    return null;
  }
}

export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const search = url.searchParams.get("search") || "";
  const after = url.searchParams.get("after");
  const before = url.searchParams.get("before");

  // Special characters hata do, warna search query toot jati hai
  const words = search.replace(/["'\\:()*]/g, " ").split(/\s+/).filter(Boolean);
  const query = ["status:active", ...words.map((w) => `title:*${w}*`)].join(" ");

  const variables = before
    ? { last: PAGE_SIZE, before, query }
    : { first: PAGE_SIZE, after, query };

  const data = await runQuery(
    admin,
    `#graphql
    query UpsellProducts($first: Int, $last: Int, $after: String, $before: String, $query: String) {
      products(first: $first, last: $last, after: $after, before: $before, query: $query) {
        pageInfo {
          hasNextPage
          hasPreviousPage
          startCursor
          endCursor
        }
        nodes {
          id
          title
          handle
          featuredImage { url }
          productPublications(first: 10) {
            nodes {
              isPublished
              channel { name }
            }
          }
          upsell: metafield(namespace: "${NAMESPACE}", key: "${UPSELL_KEY}") {
            reference {
              ... on Product {
                id
                title
                featuredImage { url }
              }
            }
          }
          percent: metafield(namespace: "${NAMESPACE}", key: "${PERCENT_KEY}") {
            value
          }
          upseltitle: metafield(namespace: "${NAMESPACE}", key: "${TITLE_KEY}") {
            value
          }
          upseldescription: metafield(namespace: "${NAMESPACE}", key: "${DESCRIPTION_KEY}") {
            value
          }
        }
      }
    }`,
    variables,
  );

  const products = data.products.nodes
    .filter((p) =>
      p.productPublications.nodes.some(
        (pub) => pub.channel?.name === "Online Store" && pub.isPublished,
      ),
    )
    .map((p) => {
      const upsell = p.upsell?.reference;
      return {
        id: p.id,
        title: p.title,
        handle: p.handle,
        imageUrl: p.featuredImage?.url || "",
        percent: p.percent?.value || "",
        upseltitle: p.upseltitle?.value || "",
        upseldescription: p.upseldescription?.value || "",
        upsell: upsell
          ? { id: upsell.id, title: upsell.title, imageUrl: upsell.featuredImage?.url || "" }
          : null,
      };
    });

  return {
    products,
    pageInfo: data.products.pageInfo,
    search,
    shop: session.shop,
    discountStatus: await findDiscount(admin),
  };
};

/* ---------------- Action ---------------- */

// Metafield definitions pehli baar save par apne aap ban jati hain
async function ensureDefinitions(admin) {
  const definitions = [
    { name: "Upsell Product", key: UPSELL_KEY, type: "product_reference" },
    {
      name: "Upsell Discount %",
      key: PERCENT_KEY,
      type: "number_integer",
      validations: [
        { name: "min", value: "1" },
        { name: "max", value: "100" },
      ],
    },
    { name: "Upsell Title", key: TITLE_KEY, type: "single_line_text_field" },
    { name: "Upsell Description", key: DESCRIPTION_KEY, type: "multi_line_text_field" },
  ];

  for (const definition of definitions) {
    const data = await runQuery(
      admin,
      `#graphql
      mutation CreateUpsellDefinition($definition: MetafieldDefinitionInput!) {
        metafieldDefinitionCreate(definition: $definition) {
          userErrors { code message }
        }
      }`,
      { definition: { ...definition, namespace: NAMESPACE, ownerType: "PRODUCT" } },
    );

    // TAKEN = pehle se bani hui hai, ye theek hai
    const error = data.metafieldDefinitionCreate.userErrors.find((e) => e.code !== "TAKEN");
    if (error) throw new Error(error.message);
  }
}

async function saveUpsell(admin, formData) {
  const productId = formData.get("productId");
  const upsellId = formData.get("upsellId");
  const percent = Number(formData.get("percent"));
  const upSelPopTitle = formData.get("upSelPopTitle");
  const upseldescription = formData.get("upseldescription");

  if (!productId || !upsellId) return "Upsell product not selected.";
  if (productId === upsellId) return "Main product and upsell product should be different.";
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
    return "Keep Discount Between  1 To 100  .";
  }

  await ensureDefinitions(admin);

  const data = await runQuery(
    admin,
    `#graphql
    mutation SaveUpsell($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) {
        userErrors { field message }
      }
    }`,
    {
      metafields: [
        {
          ownerId: productId,
          namespace: NAMESPACE,
          key: UPSELL_KEY,
          type: "product_reference",
          value: upsellId,
        },
        {
          ownerId: productId,
          namespace: NAMESPACE,
          key: PERCENT_KEY,
          type: "number_integer",
          value: String(percent),
        },
        {
          ownerId: productId,
          namespace: NAMESPACE,
          key: TITLE_KEY,
          type: "single_line_text_field",
          value: upSelPopTitle,
        },
        {
          ownerId: productId,
          namespace: NAMESPACE,
          key: DESCRIPTION_KEY,
          type: "multi_line_text_field",
          value: upseldescription,
        },

      ],
    },
  );
  return data.metafieldsSet.userErrors[0]?.message;
}

async function removeUpsell(admin, formData) {
  const ownerId = formData.get("productId");
  const data = await runQuery(
    admin,
    `#graphql
    mutation RemoveUpsell($metafields: [MetafieldIdentifierInput!]!) {
      metafieldsDelete(metafields: $metafields) {
        userErrors { field message }
      }
    }`,
    {
      metafields: [UPSELL_KEY, PERCENT_KEY, TITLE_KEY, DESCRIPTION_KEY].map((key) => ({ ownerId, namespace: NAMESPACE, key })),
    },
  );
  return data.metafieldsDelete.userErrors[0]?.message;
}

// async function activateDiscount(admin) {
//   if (await findDiscount(admin)) return "Discount pehle se bana hua hai.";

//   // const data = await runQuery(
//   //   admin,
//   //   `#graphql
//   //   mutation ActivateUpsellDiscount($discount: DiscountAutomaticAppInput!) {
//   //     discountAutomaticAppCreate(automaticAppDiscount: $discount) {
//   //       userErrors { field message }
//   //     }
//   //   }`,
//   //   {
//   //     discount: {
//   //       title: DISCOUNT_TITLE,
//   //       functionHandle: FUNCTION_HANDLE,
//   //       discountClasses: ["PRODUCT"],
//   //       startsAt: new Date().toISOString(),
//   //       combinesWith: {
//   //         orderDiscounts: true,
//   //         shippingDiscounts: true,
//   //         productDiscounts: false,
//   //       },
//   //     },
//   //   },
//   // );


//   const response = await runQuery(
//     admin,
//     `#graphql
//     mutation ActivateUpsellDiscount($discount: DiscountAutomaticAppInput!) {
//       discountAutomaticAppCreate(automaticAppDiscount: $discount) {
//         automaticAppDiscount {
//           discountId
//         }
//         userErrors {
//           field
//           message
//         }
//       }
//     }`,
//     {
//       discount: {
//         title: "Cart line, Order, Shipping discount",
//         functionHandle: FUNCTION_HANDLE,
//         discountClasses: ["PRODUCT", "ORDER", "SHIPPING"],
//         startsAt: new Date().toISOString(),
//       },
//     },
//   );

//   console.log("Shopify response:", JSON.stringify(response, null, 2));
//   return data.discountAutomaticAppCreate.userErrors[0]?.message;
// }
async function activateDiscount(admin) {
  if (await findDiscount(admin)) return "Discount pehle se bana hua hai.";

  const data = await runQuery(
    admin,
    `#graphql
    mutation ActivateUpsellDiscount($discount: DiscountAutomaticAppInput!) {
      discountAutomaticAppCreate(automaticAppDiscount: $discount) {
        automaticAppDiscount { discountId }
        userErrors { field message }
      }
    }`,
    {
      discount: {
        title: DISCOUNT_TITLE,              // findDiscount se match hona chahiye
        functionHandle: FUNCTION_HANDLE,
        discountClasses: ["PRODUCT"],       // upsell = product discount
        startsAt: new Date().toISOString(),
        combinesWith: {
          orderDiscounts: true,
          shippingDiscounts: true,
          productDiscounts: false,
        },
      },
    },
  );

  console.log("Shopify response:", JSON.stringify(data, null, 2));
  return data.discountAutomaticAppCreate.userErrors[0]?.message;
}

export const action = async ({ request }) => {
  console.log("ACTION HIT", request.headers.get("origin"));
  const { admin } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = formData.get("intent");
  const productId = formData.get("productId");

  const handlers = {
    save: { run: saveUpsell, message: "Upsell saved." },
    remove: { run: removeUpsell, message: "Upsell removed." },
    activate: { run: activateDiscount, message: "Discount activated." },
  };
  const handler = handlers[intent];
  if (!handler) return { ok: false, intent, message: "Invalid request." };

  try {
    const error = await handler.run(admin, formData);
    return { ok: !error, intent, productId, message: error || handler.message };
    // } catch (error) {
    //   console.error("Upsell action fail:", error);
    //   return { ok: false, intent, productId, message: error.message };
    // }
  } catch (error) {
    let message = error?.message;

    // Shopify library kabhi kabhi Response throw karti hai (jaise 400 Bad Request)
    if (error instanceof Response) {
      const body = await error.text().catch(() => "");
      message = `Shopify error ${error.status}: ${body || error.statusText}`;
    }
    // GraphqlQueryError ke andar detail hoti hai
    if (error?.body?.errors) {
      message = JSON.stringify(error.body.errors);
    }

    console.error("Upsell action fail:", message, error);
    return { ok: false, intent, productId, message: message || "Unknown error" };
  }
};

/* ---------------- UI ---------------- */

function Thumb({ src, alt }) {
  const style = { width: 50, height: 50, objectFit: "cover", borderRadius: 8, background: "#f1f1f1" };
  return src ? <img src={src} alt={alt} style={style} /> : <div style={style} />;
}

export default function UpsellSetup() {
  const { products, pageInfo, search, shop, discountStatus } = useLoaderData();
  const fetcher = useFetcher();
  const navigation = useNavigation();
  const [, setSearchParams] = useSearchParams();

  const [searchTerm, setSearchTerm] = useState(search);
  const [activeProduct, setActiveProduct] = useState(null);
  const [upsell, setUpsell] = useState(null);
  const [upSelPopTitle, setUpSelPopTitle] = useState("");
  const [upseldescription, setUpseldescription] = useState("");
  const [percent, setPercent] = useState(String(DEFAULT_PERCENT));

  const busy = fetcher.state !== "idle";
  const result = fetcher.data;

  // Typing rukne ke 500ms baad search
  useEffect(() => {
    if (searchTerm.trim() === search.trim()) return;
    const timer = setTimeout(() => {
      setSearchParams(searchTerm.trim() ? { search: searchTerm.trim() } : {});
    }, 500);
    return () => clearTimeout(timer); 
  }, [searchTerm, search, setSearchParams]);

  // Remove ke baad form khali karo
  useEffect(() => {
    if (result?.ok && result.intent === "remove") {
      setUpsell(null);
      setPercent(String(DEFAULT_PERCENT));
      setActiveProduct((p) => p && { ...p, upsell: null });
    }
    if (result?.ok && result.intent === "save") {
      setActiveProduct((p) => p && { ...p, upsell: true });
    }
  }, [result]);

  const configure = (product) => {
    setActiveProduct(product);
    setUpsell(product.upsell);
    setUpSelPopTitle(product.upseltitle || "");
    setUpseldescription(product.upseldescription || "");
    setPercent(product.percent || String(DEFAULT_PERCENT));
  };

  const openPicker = async () => {
    const selection = await window.shopify.resourcePicker({
      type: "product",
      multiple: false,
      filter: { variants: false },
    });
    const picked = selection?.[0];
    if (!picked) return;

    if (picked.id === activeProduct.id) {
      window.shopify.toast.show("Cannot select the same product for upsell", { isError: true });
      return;
    }
    setUpsell({
      id: picked.id,
      title: picked.title,
      imageUrl: picked.images?.[0]?.originalSrc || "",
    });
  };

  const goToPage = (params) => {
    setSearchParams(search ? { search, ...params } : params);
  };

  // Sirf usi screen ka message dikhao jahan se action hua
  const banner = result && (result.productId || null) === (activeProduct?.id || null) && (
    <s-banner tone={result.ok ? "success" : "critical"}>{result.message}</s-banner>
  );

  return (
    <s-page heading="Upsell Setup">
      {!activeProduct ? (
        <>
          <s-section heading="Discount status">
            <s-stack gap="base">
              {discountStatus ? (
                <s-text>
                  &quot;{DISCOUNT_TITLE}&quot; discount: <s-badge>{discountStatus}</s-badge>
                </s-text>
              ) : (
                <>
                  <s-text>Click for activating discount function </s-text>
                  <s-button
                    loading={busy}
                    onClick={() => fetcher.submit({ intent: "activate" }, { method: "POST" })}
                  >
                    Activate discount
                  </s-button>
                </>
              )}
              {banner}
            </s-stack>
          </s-section>

          <s-section heading="Select main product">
            <s-stack gap="base">
              <s-search-field
                label="Search products"
                placeholder="Product Name"
                value={searchTerm}
                onInput={(e) => setSearchTerm(e.target.value)}
              />

              {navigation.state === "loading" && <s-spinner accessibilityLabel="Loading" />}
              {products.length === 0 && <s-text>No products found.</s-text>}

              {products.map((product) => (
                <s-box key={product.id} padding="base" borderWidth="base" borderRadius="base">
                  <s-grid gridTemplateColumns="50px 1fr auto" gap="base" alignItems="center">
                    <Thumb src={product.imageUrl} alt={product.title} />
                    <s-stack gap="small">
                      <s-text type="strong">{product.title}</s-text>
                      <s-text>
                        {product.upsell
                          ? `Upsell: ${product.upsell.title} (${product.percent || DEFAULT_PERCENT}% off)`
                          : "Upsell not set"}
                      </s-text>
                    </s-stack>
                    <s-button
                      variant={product.upsell ? "secondary" : "primary"}
                      onClick={() => configure(product)}
                    >
                      {product.upsell ? "Edit" : "Configure"}
                    </s-button>
                  </s-grid>
                </s-box>
              ))}

              <s-stack direction="inline" gap="base" justifyContent="center">
                <s-button
                  disabled={!pageInfo.hasPreviousPage}
                  onClick={() => goToPage({ before: pageInfo.startCursor })}
                >
                  Previous
                </s-button>
                <s-button
                  disabled={!pageInfo.hasNextPage}
                  onClick={() => goToPage({ after: pageInfo.endCursor })}
                >
                  Next
                </s-button>
              </s-stack>
            </s-stack>
          </s-section>
        </>
      ) : (
        <s-section heading={activeProduct.title}>
          <s-stack gap="base">
            <s-stack direction="inline" gap="base">
              <s-button
                icon="arrow-left"
                onClick={() => setActiveProduct(null)}
              >
                Back
              </s-button>
              <s-link href={`https://${shop}/products/${activeProduct.handle}`} target="_blank">
                View On Store
              </s-link>
            </s-stack>

            <s-box padding="base" borderWidth="base" borderRadius="base">
              {upsell ? (
                <s-grid gridTemplateColumns="50px 1fr auto" gap="base" alignItems="center">
                  <Thumb src={upsell.imageUrl} alt={upsell.title} />
                  <s-text type="strong">{upsell.title}</s-text>
                  <s-button onClick={openPicker}>Change</s-button>
                </s-grid>
              ) : (
                <s-button onClick={openPicker}>Select upsell product</s-button>
              )}
            </s-box>

            <s-number-field
              label="Upsell discount (%)"
              min={1}
              max={100}
              step={1}
              value={percent}
              onInput={(e) => setPercent(e.target.value)}
            />

             <s-text-field
              label="Upsell Title"
              value={upSelPopTitle || ""}
              onInput={(e) => setUpSelPopTitle(e.target.value)}
            />
            <s-text-field
              label="Upsell Description"
              value={upseldescription || ""}
              onInput={(e) => setUpseldescription(e.target.value)}
            />

            {banner}

            <s-stack direction="inline" gap="base">
              <s-button
                variant="primary"
                loading={busy}
                disabled={!upsell}
                onClick={() =>
                  fetcher.submit(
                    { intent: "save", productId: activeProduct.id, upsellId: upsell.id, percent ,  upSelPopTitle , upseldescription },
                    { method: "POST" },
                  )
                }
              >
                Save
              </s-button>
              {activeProduct.upsell && (
                <s-button
                  tone="critical"
                  disabled={busy}
                  onClick={() =>
                    fetcher.submit(
                      { intent: "remove", productId: activeProduct.id },
                      { method: "POST" },
                    )
                  }
                >
                  Remove upsell
                </s-button>
              )}
            </s-stack>
          </s-stack>
        </s-section>
      )}
    </s-page>
  );
}

