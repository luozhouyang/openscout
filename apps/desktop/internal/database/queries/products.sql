-- name: CountProducts :one
SELECT count(*) FROM products;

-- name: ListProducts :many
SELECT id, canonical_name, description, category_id, product_type, attributes_json,
       status, decision, merged_into_id, notes, created_at, updated_at
FROM products
ORDER BY updated_at DESC, id ASC
LIMIT ? OFFSET ?;

-- name: GetProduct :one
SELECT id, canonical_name, description, category_id, product_type, attributes_json,
       status, decision, merged_into_id, notes, created_at, updated_at
FROM products
WHERE id = ?;

-- name: CreateProduct :exec
INSERT INTO products (
    id, canonical_name, description, category_id, product_type, attributes_json,
    status, decision, merged_into_id, notes, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);

-- name: UpdateProduct :execrows
UPDATE products
SET canonical_name = ?,
    description = ?,
    notes = ?,
    status = ?,
    decision = ?,
    updated_at = ?
WHERE id = ?;

-- name: DeleteProduct :execrows
DELETE FROM products WHERE id = ?;

-- name: ListProductKeywordFacets :many
SELECT pk.keyword_id, k.term, COUNT(DISTINCT p.id) AS product_count
FROM product_keywords pk
JOIN keywords k ON k.id = pk.keyword_id
JOIN products p ON p.id = pk.product_id
WHERE p.status <> 'archived' AND pk.status <> 'ignored'
GROUP BY pk.keyword_id, k.term
ORDER BY product_count DESC, k.term ASC, pk.keyword_id ASC;
