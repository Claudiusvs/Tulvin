#!/usr/bin/env Rscript
# connectome-code: R extractor built on R's own parser
#
# Called by the TypeScript ingester when Rscript is available.
# Usage: Rscript r_extract.R <filepath>
# Output: JSON to stdout (symbols + imports arrays)
#
# Why Rscript over a line-based scan:
#   - Multi-line function definitions get exact span_start / span_end
#   - source(here::here("dir","file.R")) paths resolve, which a scan misses

args <- commandArgs(trailingOnly = TRUE)
if (length(args) < 1) {
  cat('{"symbols":[],"imports":[],"error":"no file provided"}\n')
  quit(status = 1)
}

filepath <- args[1]

escape_str <- function(s) {
  s <- gsub("\\\\", "\\\\\\\\", s)
  s <- gsub('"', '\\\\"', s)
  s <- gsub("\n", "\\\\n", s)
  s <- gsub("\r", "\\\\r", s)
  s <- gsub("\t", "\\\\t", s)
  s
}

extract_r_data <- function(filepath) {
  tryCatch({
    pd <- utils::getParseData(parse(filepath, keep.source = TRUE))
    lines_src <- readLines(filepath, warn = FALSE)

    # ── Function definitions ─────────────────────────────────────────────────
    fn_token_rows <- pd[pd$token == "FUNCTION", , drop = FALSE]
    fns <- list()

    for (i in seq_len(nrow(fn_token_rows))) {
      fn_parent_id <- fn_token_rows$parent[i]
      fn_parent_row <- pd[pd$id == fn_parent_id, , drop = FALSE]
      if (nrow(fn_parent_row) == 0) next

      # fn_parent is the function-expr node; its parent is the assignment expr
      assign_expr_id <- fn_parent_row$parent[1]
      assign_expr_row <- pd[pd$id == assign_expr_id, , drop = FALSE]
      if (nrow(assign_expr_row) == 0) next

      children <- pd[pd$parent == assign_expr_id, , drop = FALSE]
      has_assign <- any(children$token %in% c("LEFT_ASSIGN", "RIGHT_ASSIGN", "EQ_ASSIGN"))
      if (!has_assign) next

      # LHS symbol: the expr child that is NOT the function-expr
      lhs_expr_children <- children[children$token == "expr" & children$id != fn_parent_id, , drop = FALSE]
      name <- NA_character_
      for (j in seq_len(nrow(lhs_expr_children))) {
        lhs_id <- lhs_expr_children$id[j]
        lhs_children <- pd[pd$parent == lhs_id & pd$token == "SYMBOL", , drop = FALSE]
        if (nrow(lhs_children) > 0) {
          name <- lhs_children$text[1]
          break
        }
      }

      if (is.na(name) || nchar(name) == 0) next

      # 0-based line numbers for TypeScript
      line1 <- fn_token_rows$line1[i] - 1L
      line2 <- assign_expr_row$line2[1] - 1L
      sig_line_idx <- fn_token_rows$line1[i]
      sig <- if (sig_line_idx <= length(lines_src)) lines_src[sig_line_idx] else paste0(name, " <- function(...)")
      sig <- substr(sig, 1L, 512L)

      fns[[length(fns) + 1]] <- list(
        name        = name,
        kind        = "function",
        span_start  = as.integer(line1),
        span_end    = as.integer(line2),
        signature   = sig,
        is_exported = TRUE
      )
    }

    # ── source() import resolution ────────────────────────────────────────────
    # Handles: source("x"), source(here::here("a","b")), source(file.path("a","b"))
    imports <- list()

    collect_str_consts <- function(root_id) {
      result <- character(0)
      queue <- root_id
      while (length(queue) > 0) {
        cur <- queue[1]; queue <- queue[-1]
        rows <- pd[pd$id == cur, , drop = FALSE]
        if (nrow(rows) == 0) next
        if (rows$token[1] == "STR_CONST") {
          val <- gsub('^[\'"]|[\'"]$', '', rows$text[1])
          result <- c(result, val)
        }
        children_ids <- pd[pd$parent == cur, "id", drop = TRUE]
        queue <- c(queue, children_ids)
      }
      result
    }

    source_calls <- pd[pd$token == "SYMBOL_FUNCTION_CALL" & pd$text == "source", , drop = FALSE]
    for (i in seq_len(nrow(source_calls))) {
      call_expr_id   <- source_calls$parent[i]
      call_parent_id_rows <- pd[pd$id == call_expr_id, "parent", drop = TRUE]
      if (length(call_parent_id_rows) == 0) next
      call_parent_id <- call_parent_id_rows[1]

      str_consts <- collect_str_consts(call_parent_id)
      if (length(str_consts) == 0) next

      # Detect here::here or file.path usage by scanning nearby tokens
      nearby <- pd[pd$id >= (call_parent_id - 5) & pd$id <= (call_parent_id + 30) &
                   pd$token %in% c("SYMBOL_FUNCTION_CALL", "SYMBOL_PACKAGE"), "text", drop = TRUE]
      is_here <- any(grepl("^(here|file\\.path)$", nearby))

      if (is_here && length(str_consts) > 1) {
        specifier <- paste(str_consts, collapse = "/")
      } else {
        specifier <- str_consts[length(str_consts)]
      }

      imports[[length(imports) + 1]] <- list(
        specifier   = specifier,
        is_relative = TRUE,
        via         = if (is_here) "here_or_filepath" else "direct"
      )
    }

    list(symbols = fns, imports = imports, error = NULL)
  }, error = function(e) {
    list(symbols = list(), imports = list(), error = conditionMessage(e))
  })
}

result <- extract_r_data(filepath)

# ── Serialize to JSON without jsonlite dependency ───────────────────────────

sym_jsons <- character(length(result$symbols))
for (i in seq_along(result$symbols)) {
  s <- result$symbols[[i]]
  sym_jsons[i] <- sprintf(
    '{"name":"%s","kind":"%s","span_start":%d,"span_end":%d,"signature":"%s","is_exported":%s}',
    escape_str(s$name), escape_str(s$kind),
    s$span_start, s$span_end,
    escape_str(s$signature),
    if (isTRUE(s$is_exported)) "true" else "false"
  )
}

imp_jsons <- character(length(result$imports))
for (i in seq_along(result$imports)) {
  m <- result$imports[[i]]
  imp_jsons[i] <- sprintf(
    '{"specifier":"%s","is_relative":%s,"via":"%s"}',
    escape_str(m$specifier),
    if (isTRUE(m$is_relative)) "true" else "false",
    escape_str(m$via)
  )
}

err_json <- if (!is.null(result$error)) {
  sprintf('"error":"%s"', escape_str(result$error))
} else {
  '"error":null'
}

cat(sprintf(
  '{"symbols":[%s],"imports":[%s],%s}\n',
  paste(sym_jsons, collapse = ","),
  paste(imp_jsons, collapse = ","),
  err_json
))
