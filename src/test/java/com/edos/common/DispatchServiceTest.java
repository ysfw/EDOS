package com.edos.common;

import org.junit.jupiter.api.Test;
import org.springframework.dao.DeadlockLoserDataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

class DispatchServiceTest {

    private final JdbcTemplate jdbc = mock(JdbcTemplate.class);
    private final DispatchService dispatchService = new DispatchService(jdbc);

    @Test
    void retriesOnceOnTransientLockContention() {
        when(jdbc.query(eq("CALL sp_dispatch_next()"), any(RowMapper.class)))
                .thenThrow(new DeadlockLoserDataAccessException("deadlock", null))
                .thenReturn(List.of());

        assertDoesNotThrow(dispatchService::dispatchNext);
        verify(jdbc, times(2)).query(eq("CALL sp_dispatch_next()"), any(RowMapper.class));
    }

    @Test
    void doesNotPropagateWhenRetryAlsoHitsTransientContention() {
        when(jdbc.query(eq("CALL sp_dispatch_next()"), any(RowMapper.class)))
                .thenThrow(new DeadlockLoserDataAccessException("deadlock", null));

        assertDoesNotThrow(dispatchService::dispatchNext);
        verify(jdbc, times(2)).query(eq("CALL sp_dispatch_next()"), any(RowMapper.class));
    }
}
